// Sunlit Valley helpers are embedded in the server relay. Only active with this pack profile.
import { shippingKeep, shippingFood } from "./sunlit.mjs";
export const SUNLIT_RELAY = String.raw`
let companionHubSunView = null, companionHubSunScan = null
let companionHubSunMachines = /^society:(loom|cheese_press|mayonnaise_machine|preserves_jar|dehydrator|fish_smoker|wine_keg|aging_cask|oil_maker|espresso_machine|seed_maker|bait_maker|crystalarium|tapper)$/
function companionHubSunStages(server, name) {
  return { has: id => companionHubHasSkill(server, name, id) === true }
}
function companionHubSunAnimal(a, day) {
  if (!a || !a.isAlive()) return null
  let petOnly=global.checkEntityTag(a,'society:pet_animal')
  if (petOnly ? !companionHubNamed(a) && !companionHubTry(()=>a.isTame()) && !companionHubTry(()=>a.getOwnerUUID()!=null) : !global.checkEntityTag(a,'society:husbandry_animal')) return null
  let d = a.persistentData, fed = Number(d.getInt('ageLastFed'))
  let pet=day>Number(d.getInt('ageLastPet'))
  if (petOnly) {
    let gift=!d.gifted && global.petGifts && global.petGifts.find(g=>String(g.animal)==String(a.type))
    return {pet:pet,gifts:gift && gift.gifts,readyGift:!!gift && Number(d.getInt('affection'))>=1000}
  }
  if (fed > day) return null
  let adult = !a.isBaby(), dairy=global.checkEntityTag(a,'society:milkable_animal'), milk = adult && dairy &&
    day - Number(d.getInt('ageLastMilked')) >= Number(global.getMilkingTimeMult(a, a.type))
  let produce = adult && day > Number(d.getInt('ageLastDroppedSpecial')) &&
    global.husbandryForagingDefinitions.some(def => String(def.animal) == String(a.type))
  let wool=adult && /^(minecraft:sheep|wildernature:minisheep)$/.test(String(a.type)) && companionHubTry(()=>a.readyForShearing())
  let cow=/(?:^|[:_])(?:cow|mooshroom|moobloom)$/.test(String(a.type))
  let magic=adult && !cow && day>Number(d.getInt('ageLastMagicHarvested'))
  return { feed: fed < day, hungry:day-fed>1, pet:pet, milk: milk, produce: produce, wool:wool, magic:magic, shear:wool || (magic && Number(d.getInt('affection'))>=500) }
}
function companionHubSunAnimals(level, j, view) {
  let b = j.box
  let box=companionHubTry(()=>{
    let Bounds=Java.loadClass('net.minecraft.world.phys.AABB')
    return new Bounds(Number(b[0]),Number(b[1]),Number(b[2]),Number(b[3])+1,Number(b[4])+1,Number(b[5])+1)
  })
  if (!box) {
    let mid=[0,1,2].map(i=>Math.floor((b[i]+b[i+3])/2))
    box=AABB.ofBlock(level.getBlock(mid[0],mid[1],mid[2]).pos).inflate(Math.max(b[3]-b[0],b[4]-b[1],b[5]-b[2])/2+1)
  }
  let day = Number(global.getDay(level))
  level.getEntitiesWithin(box).forEach(a => {
    if (a.x<b[0] || a.x>=b[3]+1 || a.y<b[1] || a.y>=b[4]+1 || a.z<b[2] || a.z>=b[5]+1) return
    if (!companionHubSunAllowed(level,j,Math.floor(a.x),Math.floor(a.z))) return
    let r = companionHubTry(() => companionHubSunAnimal(a,day))
    if (!r) return
    if (view) {
      view.livestock=true
      if (r.readyGift || (r.pet && !r.hungry && companionHubTry(()=>global.getAnimalIsNotCramped(a,1.1)))) view.pet++
      if (!r.feed && r.shear) view.shear++
      if (r.feed) view.feed++
      else { if (r.produce) view.produce++; if (r.milk) view.milk++ }
    } else {
      let uuid=companionHubTry(()=>String(a.getUUID())) || companionHubTry(()=>String(a.uuid))
      if (uuid && uuid!='undefined' && uuid!='null') j.cells.push([Math.floor(a.x),Math.floor(a.y),Math.floor(a.z),'animal',a,uuid])
    }
  })
}
// Only an actual increase from this job earns a sale. Never recreate credits from
// chest counts, pickup events, backpack totals or a later stack with the same id.
let companionHubHarvests={}
function companionHubForgetHarvest(e,id) {
  let batch=companionHubHarvests[companionHubUuid(e) || companionHubName(e)]
  if (batch) batch.credits=batch.credits.filter(r=>r.id!=id)
}
function companionHubHarvestPut(e,j,stacks,put) {
  if (j.initial) stacks.forEach(st=>{
    if (!st || st.isEmpty()) return
    let product=j.products.find(p=>companionHubSameItem(p.st,st))
    if (!product) { product={st:st.copy(),n:0}; j.products.push(product) }
    product.n+=Number(st.count)
  })
  if (!companionHubCfg.sunShip || !j.id) { put(e,stacks); return }
  let before=companionHubStacks(e).map(s=>Number(s.count))
  put(e,stacks)
  let key=companionHubUuid(e) || companionHubName(e), batch=companionHubHarvests[key]
  if (!batch || batch.op!=j.id) {
    batch={op:j.id,dim:companionHubDim(e),credits:[]}
    companionHubHarvests[key]=batch
  }
  batch.until=Date.now()+300000
  let after=companionHubStacks(e)
  batch.credits=batch.credits.filter(r=>after[r.slot]===r.s && !r.s.isEmpty() && before[r.slot]==r.total)
  after.forEach((s,i)=>{
    if (s.isEmpty() || s.nbt) return
    let total=Number(s.count), gain=total-(before[i]||0)
    if (!(gain>0)) return
    let r=batch.credits.find(c=>c.slot==i && c.s===s)
    if (r) { r.n+=gain; r.total=total }
    else batch.credits.push({slot:i,s:s,id:companionHubShort(s.id),n:gain,total:total})
  })
}
function companionHubHarvestTake(e,op,id,n) {
  let batch=companionHubHarvests[companionHubUuid(e) || companionHubName(e)], taken=[]
  if (!op || !batch || batch.op!=op || batch.until<Date.now() || batch.dim!=companionHubDim(e)) return taken
  let slots=companionHubStacks(e)
  batch.credits.forEach(r=>{
    if (r.id!=id || !(n>0) || !r.n) return
    let s=slots[r.slot]
    if (s!==r.s || s.isEmpty() || s.nbt || companionHubShort(s.id)!=id || Number(s.count)!=r.total) { r.n=0; return }
    let qty=Math.min(n,r.n)
    taken.push(s.split(qty))
    r.n-=qty; r.total-=qty; n-=qty
  })
  return taken
}
function companionHubSunRecord(e,j,st) {
  let id = companionHubShort(st.id)
  j.got[id] = (j.got[id] || 0) + Number(st.count)
  companionHubHarvestPut(e,j,[st],companionHubStash)
}
function companionHubSunCare(server,e,j,a,act) {
  let day = Number(global.getDay(e.level)), r = companionHubSunAnimal(a,day), b = j.box
  if (!r || companionHubDim(a) != j.dim || a.x<b[0] || a.x>=b[3]+1 || a.z<b[2] || a.z>=b[5]+1 || a.y<b[1] || a.y>=b[4]+1) return false
  let wants = k => j.jobs.indexOf(k)>=0
  if (act && (companionHubDist(e,a)>4.5 || !e.hasLineOfSight(a))) { companionHubFarmNote(j,'가축에 닿지 않음'); return false }
  let d = a.persistentData, stages = companionHubSunStages(server,j.name)
  let food = r.feed && wants('feed') && companionHubStacks(e).find(s => !s.isEmpty() && String(s.id)=='society:animal_feed')
  if (food) {
    if (!act) return true
    let affinity = Number(d.getInt('affection')) || 1
    let mult = stages.has('animal_whisperer') || d.bribed ? 2 : 1
    if (stages.has('animal_fancy')) mult += 0.5
    d.putInt('ageLastFed',day)
    if (Number(d.getInt('ageLastFed')) != day) return false
    food.shrink(1)
    j.n.feed++
    d.putInt('affection',affinity+10*mult)
    a.heal(4)
  }
  let split=j.auto || j.splitBarn
  let touch=wants('pet') || (!split && (wants('shear') || wants('milk') || wants('produce')))
  let pet=r.pet && touch && (!r.hungry || food)
  if (pet && !companionHubTry(()=>global.getAnimalIsNotCramped(a,1.1))) {
    companionHubFarmNote(j,'공간이 좁아 쓰다듬기 보류'); pet=false
  }
  if (pet) {
    if (!act) return true
    let mult=(stages.has('animal_whisperer') || d.bribed ? 2 : 1)+(stages.has('animal_fancy') ? 1 : 0)
    let gain=10*mult*(a.isBaby() ? (stages.has('fostering') ? 10 : 2) : 1)
    d.putInt('ageLastPet',day)
    if (Number(d.getInt('ageLastPet'))!=day) return false
    d.putInt('affection',Number(d.getInt('affection'))+gain)
    j.n.pet++
    companionHubTry(()=>e.level.spawnParticles('minecraft:heart',true,a.x,a.y+1.5,a.z,0,0.1,0,1,0.01))
  }
  // A pet's one-time gift belongs to the player, never to the shipping queue.
  if (touch && r.gifts && r.gifts.length && Number(d.getInt('affection'))>=1000 && !d.gifted) {
    let owner=companionHubOwner(server)
    if (owner && companionHubDim(owner)==j.dim && companionHubDist(owner,a)<=24) {
      if (!act) return true
      let gift=Item.of(r.gifts[Math.floor(Math.random()*r.gifts.length)])
      if (gift && !gift.isEmpty()) {
        d.gifted=true
        companionHubPut(owner,[gift])
        j.n.gift++
        return true
      }
    }
  }
  if (r.feed && !food) {
    if (r.hungry || wants('feed') || wants('milk') || wants('produce')) companionHubFarmNote(j,'오늘 사료부터 필요')
    return !!pet
  }
  let milk = wants('milk') && r.milk
  if (milk && !companionHubStacks(e).some(s => !s.isEmpty() && String(s.id)=='society:milk_pail')) {
    companionHubFarmNote(j,'착유통 필요'); milk=false
  }
  let produce = (split?wants('produce'):touch) && r.produce
  let magic=r.magic && Number(d.getInt('affection'))>=500
  let shear=wants('shear') && (r.wool || magic)
  if (shear && !companionHubStacks(e).some(s=>!s.isEmpty() && String(s.id)=='society:magic_shears')) {
    companionHubFarmNote(j,'마법가위 필요'); shear=false
  }
  if (!milk && !produce && !shear) return !!(food || pet)
  if (!(companionHubFreeSlots(e)>0)) { companionHubFarmNote(j,'빈 주머니 칸 필요'); return false }
  if (!act) return true
  if (milk) {
    let st = global.getMilk(e.level,a,d,null,day,true,undefined,stages)
    if (st && st != -1 && !st.isEmpty()) { companionHubSunRecord(e,j,st); j.n.milk++ }
  }
  if (produce && companionHubFreeSlots(e)>0) {
    // The pack owns the daily roll, item pools, counts and last-harvest date.
    let drops = []
    let roll = (data,today,chance,hungry,minHearts,mult,id,quality) => {
      let hearts = Math.floor(Number(data.getInt('affection'))/100)
      if (hungry || hearts<minHearts || Math.random()>chance) return
      let mood = global.getOrFetchMood(e.level,a,day,null)
      if (String(id).indexOf('large')>=0 && Math.random()>(mood+hearts*10)/256) return
      let q = quality && mood>=160 ? global.getHusbandryQuality(hearts,mood) : 0
      let st = Item.of(mult+'x '+id,q>0 ? '{quality_food:{effects:[],quality:'+q+'}}' : null)
      if (st && !st.isEmpty()) drops.push(st)
    }
    global.handleSpecialHarvest(e.level,a,null,server,undefined,undefined,undefined,roll,stages)
    if (Number(d.getInt('ageLastDroppedSpecial')) == day) {
      drops.forEach(st => companionHubSunRecord(e,j,st))
      if (drops.length) j.n.produce++
      else companionHubFarmNote(j,'오늘 추가 생산물 없음')
    }
  }
  if (shear && companionHubFreeSlots(e)>0) {
    let done=false
    if (r.wool && a.readyForShearing()) {
      let wool=companionHubItemOk('minecraft:'+String(a.getColor().getName())+'_wool',1+Math.floor(Math.random()*4))
      if (wool) {
        a.setSheared(true)
        companionHubSunRecord(e,j,wool)
        done=true
      }
    }
    if (magic && companionHubFreeSlots(e)>0) {
      // Heretic would attack the animal. Keep the pack's normal cooldown, cost and loot roll.
      let safe={has:k=>String(k)!='heretic' && stages.has(k)}
      let out=global.getMagicShearsOutput(e.level,a,null,undefined,safe)
      if (out && out!=-1 && Number(d.getInt('ageLastMagicHarvested'))==day) {
        companionHubArr(out).forEach(st=>{if (st && !st.isEmpty()) companionHubSunRecord(e,j,st)})
        done=true
      }
    }
    if (done) {
      j.n.shear++
      companionHubTry(()=>server.runCommandSilent('execute in '+j.dim+' run playsound minecraft:entity.sheep.shear block @a '+a.x+' '+a.y+' '+a.z))
    }
  }
  return true
}
let companionHubSunLattice=/^(?:(?:vinery|nethervinery):[a-z_]+_lattice|vinery:grapevine_stem|nethervinery:obsidian_stem)$/
function companionHubSunReserve() {
  let value=Number(companionHubCfg.sunReserve)
  return isNaN(value)?1:Math.max(0,Math.floor(value))
}
// Match the pack's Ribbit Hut. Only reset age on a planted, ripe trellis.
function companionHubSunGrape(b) {
  if (String(b.properties.get('age'))!='4') return ''
  let grape=String(b.properties.get('grape'))
  if (/^(red|white)$/.test(grape)) return 'vinery:'+grape+'_grape'
  if (/^(crimson|warped)$/.test(grape)) return 'nethervinery:'+grape+'_grape'
  let parts=/^(savanna|jungle|taiga)_(red|white)$/.exec(grape)
  return parts?'vinery:'+parts[1]+'_grapes_'+parts[2]:''
}
function companionHubSunPickGrape(e,j,b,act) {
  if ((j.machine && j.machine!='lattice') || !j.jobs.some(k=>/^(collect|fruit|harvest)$/.test(k))) return false
  let id=companionHubSunGrape(b)
  if (!id || companionHubFreeSlots(e)===0) return false
  if (!act) return true
  let st=companionHubItemOk(id,4)
  if (!st || String(st.id)!=id) return false
  let props=b.getProperties(), grape=String(b.properties.get('grape'))
  let age=/_lattice$/.test(String(b.id))?'1':'2'
  props.age=age
  b.set(b.id,props)
  let after=e.level.getBlock(b.x,b.y,b.z)
  if (String(after.id)!=String(b.id) || String(after.properties.get('age'))!=age || String(after.properties.get('grape'))!=grape) return false
  companionHubSunRecord(e,j,st)
  if (j.jobs.indexOf('collect')>=0) j.n.collect++
  else j.n.fruit++
  return true
}
function companionHubSunTapValid(level,b) {
  let log=global.getTapperLog(level,b)
  return log && log.hasTag('society:tappable_blocks') && global.tapperRecipes.get(String(log.id)) && !global.hasMultipleTappers(level,b)
}
function companionHubSunMachine(b) {
  let id = String(b.id)
  if (!companionHubSunMachines.test(id)) return null
  let p = b.properties, data = b.getEntityData().data
  if (data.recipe === undefined || data.stage === undefined) return null
  let recipe = String(data.recipe), stage = Number(data.stage)
  let working = String(p.get('working')), mature = String(p.get('mature'))
  if (mature=='true' && recipe) return { state:'ready', recipe:recipe, stage:stage }
  if (working=='true') return { state:'working' }
  if (working=='false' && mature=='false' && stage>=0) return { state:stage || recipe ? 'partial' : 'empty', recipe:recipe, stage:stage }
  return null
}
// Work with actual pack recipes. Ordered phases let fresh wine reach the aging cask
// and give the keg first choice of fruit before preserves or dehydration.
let companionHubSunOrder=['wine_keg','aging_cask','preserves_jar','crystalarium','tapper','cheese_press','mayonnaise_machine','loom','fish_smoker','oil_maker','espresso_machine','dehydrator']
function companionHubSunRank(level,c) {
  let id=String(level.getBlock(c[0],c[1],c[2]).id).split(':')[1]
  return companionHubSunOrder.indexOf(id)
}
function companionHubSunBase(dim,x,y,z) {
  return companionHubProtected(dim,x,y,z) || (dim=='minecraft:overworld' &&
    companionHubArr(companionHubCfg.sunStorage).some(p=>Math.hypot(x-p[0],y-p[1],z-p[2])<=10))
}
function companionHubSunShared(e,j,range,baseOnly,center) {
  let origin=center || e
  let level=e.level, dim=companionHubDim(e)
  let reserved=companionHubArr(companionHubCfg.ownChests)
  let free=companionHubArr(companionHubCfg.freeChests)
  let signed=companionHubArr(baseOnly=='delivery' && companionHubCfg.sunDeposit || companionHubCfg.sunStorage)
  let general=companionHubArr(companionHubCfg.sunGeneral)
  let homes=baseOnly=='delivery'?companionHubHomeBoxes(dim):null
  return companionHubChests(level,origin.x,origin.y,origin.z,range).filter(c=>{
    let mate=companionHubTry(()=>companionHubChestMate(level,c.x,c.y,c.z))
    let matches=o=>o[1]==c.y && ((o[0]==c.x && o[2]==c.z) || (mate && o[0]==mate[0] && o[2]==mate[2]))
    if (reserved.some(matches)) return false
    let lab=companionHubChestLab(level,c,j)
    if (lab && lab.keep) return false
    if (free.some(matches) && !(baseOnly=='delivery' && lab && lab.misc)) return false
    if (!baseOnly || companionHubProtected(dim,c.x,c.y,c.z)) return true
    if (baseOnly=='delivery' && c.d<=10) return true
    if (homes && companionHubIsHome(homes,c,mate,lab)) return true
    if (dim!='minecraft:overworld') return false
    if (signed.some(matches) && lab) return true
    if (!lab && general.some(matches)) {
      return signed.some(p=>Math.hypot(c.x-p[0],c.y-p[1],c.z-p[2])<=10 &&
        level.hasChunk(p[0]>>4,p[2]>>4) && companionHubChestSign(level,p[0],p[1],p[2]))
    }
    return false
  })
}
// Sunlit registers both tools as unstackable. Keep the origin on the actual item
// through inventory swaps and reloads. A receipt alone can never create an item.
let companionHubBarnTools={shear:'society:magic_shears',milk:'society:milk_pail'}
let companionHubLoanTag='CompanionHubBarnLoan'
function companionHubSunLoans(e) {
  let loans=[]
  companionHubStacks(e).forEach(s=>{
    if (s.isEmpty() || !/^society:(milk_pail|magic_shears)$/.test(String(s.id)) || Number(s.count)!=1) return
    let origin=companionHubTry(()=>JSON.parse(String(s.getTag().getString(companionHubLoanTag))))
    if (origin && origin.id==String(s.id) && origin.dim=='minecraft:overworld' &&
        [origin.x,origin.y,origin.z,origin.slot].every(n=>typeof n=='number' && isFinite(n) && Math.floor(n)==n)) {
      loans.push({st:s,origin:origin})
    }
  })
  return loans
}
function companionHubSunToolBox(e,c) {
  let mate=companionHubChestMate(e.level,c.x,c.y,c.z)
  if (!mate && /^(left|right)$/.test(String(e.level.getBlock(c.x,c.y,c.z).properties.get('type')))) return false
  let safe=(x,z)=>e.level.hasChunk(x>>4,z>>4) && !(companionHubSunLand && companionHubSunLand.other[(x>>4)+','+(z>>4)])
  if (!safe(c.x,c.z) || (mate && !safe(mate[0],mate[2]))) return false
  return true
}
function companionHubSunToolSources(e,center) {
  let found=[], seen={}
  if (!companionHubCfg.sunPantry || companionHubDim(e)!='minecraft:overworld') return found
  let visit=c=>{
    let key=[c.x,c.y,c.z].join(',')
    if (seen[key] || Math.hypot(c.x-center.x,c.y-center.y,c.z-center.z)>96 || !companionHubSunToolBox(e,c)) return
    seen[key]=true
    for (let i=0;i<Number(c.be.getContainerSize());i++) {
      let s=c.be.getItem(i)
      if (!s || s.isEmpty() || Number(s.count)!=1) continue
      let id=String(s.id)
      if (id!=companionHubBarnTools.shear && id!=companionHubBarnTools.milk) continue
      if (s.getTag() && String(s.getTag().getString(companionHubLoanTag))) continue
      found.push({x:c.x,y:c.y,z:c.z,dim:'minecraft:overworld',block:String(e.level.getBlock(c.x,c.y,c.z).id),slot:i,key:key+','+i,id:id})
    }
  }
  companionHubSunShared(e,{},48,true,center).forEach(visit)
  let base=companionHubNums(companionHubCfg.sunBase || [])
  if (base.length==3 && Math.hypot(center.x-base[0],center.y-base[1],center.z-base[2])<=96)
    companionHubSunShared(e,{},16,true,{x:base[0],y:base[1],z:base[2]}).forEach(visit)
  return found
}
function companionHubSunLiveBox(server,e,t) {
  let p=companionHubOwner(server)
  if (!companionHubCfg.sunPantry || !p || companionHubDim(p)!=t.dim || companionHubDim(e)!=t.dim ||
      !e.level.hasChunk(t.x>>4,t.z>>4) || String(e.level.getBlock(t.x,t.y,t.z).id)!=t.block) return null
  companionHubSunClaims(p,true,server)
  return companionHubSunShared(e,{},2,true,t).find(c=>c.x==t.x && c.y==t.y && c.z==t.z && companionHubSunToolBox(e,c))
}
function companionHubSunToolWalk(e,j,t) {
  if (!j.toolAt) { j.toolAt=Date.now(); j.triedFeet={}; j.toolBest=Infinity }
  if (Date.now()-j.toolAt>35000 || !e.level.hasChunk(t.x>>4,t.z>>4) || !companionHubGoXZ) return false
  let distance=companionHubSunToolDistance(e,t)
  if (distance<j.toolBest-1) { j.toolBest=distance; j.walkAt=Date.now() }
  if (!j.walking || Date.now()-j.walkAt>5000) {
    if (j.routeTo) j.triedFeet[j.routeTo.map(n=>Math.floor(n)).join(',')]=1
    companionHubSunStopWalk(e,j)
    j.walkAt=Date.now()
    companionHubApproach(e,j,t.x,t.y,t.z)
    if (!j.routeTo) return false
    j.walking=true
  }
  return true
}
function companionHubSunToolDistance(e,t) {
  return Math.hypot(e.x-t.x-0.5,e.y-t.y-0.5,e.z-t.z-0.5)
}
function companionHubSunPlanTools(e,j) {
  if (!companionHubCfg.sunPantry || !j.jobs.some(k=>companionHubBarnTools[k])) return
  let b=j.box, day=Number(global.getDay(e.level)), sources=null
  let feed=j.jobs.indexOf('feed')>=0 && companionHubCounts(e)['society:animal_feed']
  let animals=j.cells.filter(c=>c[3]=='animal').map(c=>companionHubSunAnimal(c[4],day))
  j.tools=[]
  Object.keys(companionHubBarnTools).forEach(k=>{
    let id=companionHubBarnTools[k]
    if (j.jobs.indexOf(k)<0 || companionHubCounts(e)[id] || !animals.some(a=>a && a[k] && (!a.feed || feed))) return
    if (!(companionHubFreeSlots(e)>=j.tools.length+2)) { companionHubFarmNote(j,'도구와 생산물을 넣을 빈 칸 필요'); return }
    if (!sources) sources=companionHubSunToolSources(e,{x:(b[0]+b[3]+1)/2,y:b[1]+4,z:(b[2]+b[5]+1)/2})
    let t=sources.find(r=>r.id==id && (!j.loan.length || j.loan.indexOf(r.key)>=0) &&
      !companionHubFarms.some(f=>f!=j && f.tools && f.tools.some(q=>q.key==r.key)))
    if (t) j.tools.push(t)
  })
}
function companionHubSunFetchTool(server,e,j,t) {
  if (companionHubCounts(e)[t.id] || !companionHubCfg.sunPantry || !(companionHubFreeSlots(e)>=2)) return false
  if (companionHubSunToolDistance(e,t)>4.5) return companionHubSunToolWalk(e,j,t)
  let c=companionHubSunLiveBox(server,e,t)
  if (!c) return false
  let s=c.be.getItem(t.slot), main=e.getLivingInventory().main
  if (!s || s.isEmpty() || String(s.id)!=t.id || Number(s.count)!=1 || (s.getTag() && String(s.getTag().getString(companionHubLoanTag)))) return false
  for (let i=0;i<main.size();i++) {
    if (!main.get(i).isEmpty()) continue
    c.be.setItem(t.slot,companionHubEmpty)
    try {
      s.getOrCreateTag().putString(companionHubLoanTag,JSON.stringify(t))
      main.set(i,s)
    } catch (err) {
      companionHubTry(()=>s.removeTagKey(companionHubLoanTag))
      c.be.setItem(t.slot,s)
      throw err
    } finally { c.be.setChanged() }
    j.borrowed=true
    break
  }
  return false
}
function companionHubSunReturnTools(server,e,j,walk) {
  let pending=companionHubSunLoans(e)
  for (let i=0;i<pending.length;i++) {
    let s=pending[i].st, t=pending[i].origin
    if (t.dim!=companionHubDim(e) || !companionHubCfg.sunPantry) continue
    let d=companionHubSunToolDistance(e,t)
    if (d>4.5) {
      if (!walk || d>112) continue
      if (!j.toolAt) {
        let target=companionHubSunLiveBox(server,e,t)
        if (!target) continue
        let k=0, size=Number(target.be.getContainerSize())
        while (k<size && !target.be.getItem(k).isEmpty()) k++
        if (k==size) continue
      }
      if (companionHubSunToolWalk(e,j,t)) return true
      companionHubSunStopWalk(e,j); j.toolAt=0
      continue
    }
    companionHubSunStopWalk(e,j); j.toolAt=0
    let c=companionHubSunLiveBox(server,e,t)
    if (!c) continue
    let n=Number(c.be.getContainerSize()), slot=t.slot
    if (slot<0 || slot>=n || !c.be.getItem(slot).isEmpty()) {
      slot=0
      while (slot<n && !c.be.getItem(slot).isEmpty()) slot++
      if (slot==n) continue
    }
    let item=s.copy()
    item.removeTagKey(companionHubLoanTag)
    c.be.setItem(slot,item)
    s.shrink(1)
    c.be.setChanged()
    j.n.returntools++
  }
  if (companionHubSunLoans(e).length) companionHubFarmNote(j,'도구 반납 대기 · 원래 상자와 빈 칸 확인')
  return false
}
function companionHubSunSources(e,j,center) {
  let rows=[]
  let add=(st,c)=>{
    if (!st || st.isEmpty() || st.nbt || (j.keep||[]).indexOf(companionHubShort(st.id))>=0) return
    rows.push({st:st,be:c?c.be:null,c:c})
  }
  companionHubStacks(e).forEach(s=>add(s,null))
  if (!companionHubCfg.sunPantry) return rows
  companionHubSunShared(e,j,48,true,center).forEach(c=>{
    let n=Number(c.be.getContainerSize())
    for (let i=0;i<n;i++) add(companionHubTry(()=>c.be.getItem(i)),c)
  })
  return rows
}
// Allocate the available material once for the whole run. The reserve is per
// item, not per machine. Only item IDs, quantities and coordinates survive a tick.
function companionHubSunPlan(server,e,j) {
  let center={x:(j.box[0]+j.box[3])/2,y:(j.box[1]+j.box[4])/2,z:(j.box[2]+j.box[5])/2}
  let rows=companionHubSunSources(e,j,center), stock={}, reserve=companionHubSunReserve()
  rows.forEach(r=>{
    let key=String(r.st.id)
    let a=stock[key] || (stock[key]={key:key,n:0,price:companionHubPrice(key),sample:r.st})
    if (companionHubSameItem(a.sample,r.st)) a.n+=Number(r.st.count)
  })
  let choices=Object.keys(stock).map(k=>stock[k])
  let plans={}, demand={}
  j.cells=j.cells.filter(c=>companionHubTry(()=>{
    let b=e.level.getBlock(c[0],c[1],c[2]), state=companionHubSunMachine(b)
    if (!state || state.state!='empty') return false
    let id=String(b.id), pos=[c[0],c[1],c[2]].join(',')
    if (id=='society:tapper') return !!companionHubSunTapValid(e.level,b)
    let setup=global.getArtisanMachineData(null,b,String(b.properties.get('upgraded'))=='true',companionHubSunStages(server,j.name))
    if (!setup || !setup.recipes) return false
    let n=setup.multipleInputs?Number(setup.stageCount):1
    let preferred=j.crystals && j.crystals[pos]
    let best=choices.filter(a=>{
      if (a.n<n+reserve || (preferred && a.key!=preferred)) return false
      if (id=='society:espresso_machine' && a.key!='herbalbrews:ground_coffee') return false
      return setup.recipes.get(a.key) || (id=='society:loom' && setup.recipes.get('#minecraft:wool') && a.sample.hasTag('minecraft:wool'))
    }).sort((a,b)=>b.price-a.price || b.n-a.n || (a.key<b.key?-1:1))[0]
    if (!best) return false
    best.n-=n
    plans[pos]={id:id,key:best.key,need:n}
    demand[best.key]=(demand[best.key]||0)+n
    return true
  }))
  j.plans=plans
  j.limit={}
  if (Object.keys(demand).length) {
    j.supply={center:center,demand:demand,visited:{}}
    companionHubSunLoad(e,j,rows)
  }
}
function companionHubSunStopWalk(e,j) {
  if (j.walking) companionHubTry(()=>e.controller.cancelUserTask())
  j.walking=false; j.walkCell=null; j.routeTo=null
}
// Pick up the whole shopping list within reach, then visit the closest
// remaining source. Recount the live inventory and chest contents on arrival.
function companionHubSunLoad(e,j,rows) {
  let t=j.supply, stock={}, remaining={}, reserve=companionHubSunReserve()
  rows.forEach(r=>{
    let k=String(r.st.id)
    if (!t.demand[k]) return
    let a=stock[k] || (stock[k]={all:0,pocket:0})
    a.all+=Number(r.st.count)
    if (!r.be) a.pocket+=Number(r.st.count)
  })
  Object.keys(t.demand).forEach(k=>{
    let a=stock[k] || {all:0,pocket:0}
    let allowed=Math.max(0,Math.min(t.demand[k],a.all-reserve))
    j.limit[k]=Math.min(a.pocket,allowed)
    remaining[k]=allowed-j.limit[k]
  })
  let next=null, distance=1e9, full=false
  for (let i=0;i<rows.length;i++) {
    let r=rows[i], c=r.c, k=String(r.st.id)
    if (!c || !remaining[k]) continue
    let d=Math.hypot(c.x+0.5-e.x,c.y+0.5-e.y,c.z+0.5-e.z)
    if (d>4.5) continue
    let part=r.st.split(Math.min(remaining[k],Number(r.st.count))), n=Number(part.count)
    try { e.getLivingInventory().insertStack(part) }
    finally {
      if (!part.isEmpty()) r.st.grow(Number(part.count))
      r.be.setChanged()
    }
    let moved=n-Number(part.count)
    if (moved) companionHubForgetHarvest(e,companionHubShort(k))
    remaining[k]-=moved
    j.limit[k]+=moved
    if (!part.isEmpty()) { full=true; companionHubFarmNote(j,'재료를 넣을 빈 칸 필요') }
  }
  if (!full) rows.forEach(r=>{
    let c=r.c, k=String(r.st.id)
    if (!c || !remaining[k] || r.st.isEmpty()) return
    let pos=[c.x,c.y,c.z].join(',')
    let d=Math.hypot(c.x+0.5-e.x,c.y+0.5-e.y,c.z+0.5-e.z)
    if (d<=4.5 || d>=distance || t.visited[pos]) return
    next={x:c.x,y:c.y,z:c.z,pos:pos}; distance=d
  })
  if (!next) { j.supply=null; return false }
  t.box=next; t.at=Date.now()
  return true
}
function companionHubSunTripTick(server,e,j) {
  let t=j.supply, target=t.box, level=e.level
  if (!companionHubCfg.sunPantry || !companionHubCfg.sunStock ||
      !level.hasChunk(target.x>>4,target.z>>4) || Date.now()-t.at>35000) {
    companionHubFarmNote(j,'재료 운반 중단 · 확보한 재료만 사용')
    return false
  }
  let d=Math.hypot(target.x+0.5-e.x,target.y+0.5-e.y,target.z+0.5-e.z)
  if (d>4.5) {
    if (!j.walking || Date.now()-j.walkAt>5000) {
      if (!companionHubGoXZ) return false
      j.walking=true; j.walkAt=Date.now()
      companionHubApproach(e,j,target.x,target.y,target.z)
      if (!j.routeTo) { companionHubFarmNote(j,'재료 운반 경로 없음'); return false }
    }
    return true
  }
  companionHubSunStopWalk(e,j)
  t.visited[target.pos]=true
  j.labAt={}
  // Do not pull ingredients for machines another companion has filled.
  t.demand={}
  j.cells.forEach(c=>{
    let p=j.plans[[c[0],c[1],c[2]].join(',')]
    if (!p || !level.hasChunk(c[0]>>4,c[2]>>4)) return
    let b=level.getBlock(c[0],c[1],c[2])
    let state=companionHubTry(()=>companionHubSunMachine(b))
    if (String(b.id)==p.id && state && state.state=='empty') t.demand[p.key]=(t.demand[p.key]||0)+p.need
  })
  j.limit={}
  let more=companionHubSunLoad(e,j,companionHubSunSources(e,j,t.center))
  // Use the same stop for completed goods, without taking inputs earmarked for refills.
  if (!more && companionHubCfg.sunStore && !companionHubCfg.sunShip && j.products.length)
    companionHubSunDeliver(server,e,j,true)
  return more
}
// Preserve pre-job quantities separately for each tag variant and inventory.
function companionHubSunInventory(e) {
  let slots=companionHubStacks(e).filter(s=>!s.isEmpty()).map(s=>({st:s.copy()}))
  let h=companionHubPackInv(e)
  if (h) for (let i=0;i<h.getSlots();i++) {
    let s=h.getStackInSlot(i)
    if (s && !s.isEmpty()) slots.push({st:s.copy(),pack:true})
  }
  return slots
}
function companionHubSunRows(e,j,atPantry) {
  let inv=companionHubSunInventory(e), rows=[]
  j.products.forEach(p=>{
    let id=companionHubShort(p.st.id)
    if (!p.n || (j.keep||[]).indexOf(id)>=0) return
    let count=(slots,pack)=>slots.reduce((n,r)=>n+(!!r.pack==pack && companionHubSameItem(p.st,r.st)?Number(r.st.count):0),0)
    let reserved=atPantry ? j.limit[String(p.st.id)] || 0 : 0
    let pocket=Math.min(p.n,Math.max(0,count(inv,false)-count(j.initial,false)-reserved))
    let pack=Math.min(p.n-pocket,Math.max(0,count(inv,true)-count(j.initial,true)))
    if (pocket || pack) rows.push({id:id,p:p,pocket:pocket,pack:pack})
  })
  return rows
}
// Plan each product independently. A stop at a grain chest must not divert fruit
// whose own chest is across the room. Always check the live contents on arrival.
function companionHubSunTarget(e,j,row,groups,room) {
  room=room || companionHubWarehouse(e.level,j,groups)
  if (room.active) {
    let route=companionHubWarehouseRoutes(room,j,row.p.st,false)[0]
    return route?route.box.cells:null
  }
  let best=null, most=-1
  groups.forEach(cells=>{
    if (!cells.some(c=>companionHubChestRoom(c.be,row.p.st))) return
    let n=companionHubCfg.preferStocked===false?0:companionHubStockCount(cells,row.p.st)
    if (n>most) {most=n;best=cells}
  })
  return best
}
function companionHubSunStoreRow(e,j,row,cells) {
  let move=(s,pack)=>{
    let key=pack?'pack':'pocket'
    if (!row[key] || !s || s.isEmpty() || !companionHubSameItem(s,row.p.st)) return
    let n=Math.min(row[key],Number(s.count))
    let part=s.copy()
    part.setCount(n)
    try {
      companionHubChestFill([cells],part,true)
      if (!part.isEmpty()) companionHubChestFill([cells],part,false)
    } finally {
      let moved=n-Number(part.count)
      if (moved) {
        s.shrink(moved); row[key]-=moved; row.p.n-=moved; j.n.store+=moved
        companionHubForgetHarvest(e,row.id)
      }
    }
  }
  if (row.pocket) companionHubStacks(e).forEach(s=>move(s,false))
  let h=row.pack && companionHubPackInv(e)
  if (h) for (let i=0;i<h.getSlots() && row.pack;i++) {
    let s=h.getStackInSlot(i)
    if (!s || s.isEmpty() || !companionHubSameItem(s,row.p.st)) continue
    let part=h.extractItem(i,row.pack,false)
    if (!part || part.isEmpty()) continue
    try { move(part,true) }
    finally {
      if (!part.isEmpty()) {
        let rest=h.insertItem(i,part,false)
        if (rest && !rest.isEmpty()) companionHubStash(e,[rest])
      }
    }
  }
}
function companionHubSunDeliver(server,e,j,atPantry) {
  if (!atPantry && j.deliveryUntil && Date.now()>j.deliveryUntil) {
    companionHubFarmNote(j,'보관 시간 초과 · 남은 물품은 소지 중'); return false
  }
  if (!atPantry && j.delivery && companionHubCfg.sunStore) {
    let c=j.delivery
    if (Math.hypot(e.x-c.x-0.5,e.y-c.y-0.5,e.z-c.z-0.5)>5.5)
      return companionHubSunWalkGoods(e,j,c,false)
    companionHubSunStopWalk(e,j)
    j.delivery=null; j.routeAt=0
  }
  let rows=companionHubSunRows(e,j,atPantry)
  if (!rows.length) return false
  if (!atPantry && companionHubCfg.sunShip && (j.auto || j.cycle) && !j.binDone) {
    let inv=companionHubCounts(e)
    let ship=[]
    rows.forEach(r=>{
      if (!r.pocket || r.p.st.nbt || (!j.cycle && ${shippingKeep}.test(r.id))) return
      let reserve=!j.cycle && ${shippingFood}.test(r.id)?10:2
      let n=Math.min(r.pocket,inv[r.id]-reserve)
      if (n>0 && companionHubPrice(r.id)>0) ship.push([r.id,n])
    })
    let bin=ship.length && companionHubTry(()=>companionHubPickMachine(e,{match:{contains:'shipping_bin'}}))
    if (bin && bin.d>5) return companionHubSunWalkGoods(e,j,bin,true)
    companionHubSunStopWalk(e,j)
    j.binDone=true; j.routeAt=0
    if (bin) {
      let put=companionHubMachinePut(e,{m:bin,sunShip:true,harvestOp:j.id,items:ship})
      Object.keys(put).forEach(k=>{j.n.ship+=put[k]})
      return true
    }
  }
  if (!companionHubCfg.sunStore) return false
  j.labAt={}
  let boxes=companionHubSunShared(e,j,48,'delivery')
  let groups=companionHubChestGroups(e.level,boxes)
  let room=companionHubWarehouse(e.level,j,groups)
  let next=null, before=j.n.store, left=false
  rows.forEach(r=>{
    let cells=companionHubSunTarget(e,j,r,groups,room)
    if (cells && cells[0].d<=5.5) companionHubSunStoreRow(e,j,r,cells)
    else if (cells && (!next || cells[0].d<next.d)) next=cells[0]
    if (r.pocket || r.pack) left=true
  })
  if (atPantry || !left) return false
  if (next) {
    j.delivery={x:next.x,y:next.y,z:next.z}
    return companionHubSunWalkGoods(e,j,j.delivery,false)
  }
  if (j.n.store>before) return true
  companionHubFarmNote(j,(j.storeReason?j.storeReason+' · ':'')+'남은 수확물은 소지 중')
  return false
}
function companionHubSunWalkGoods(e,j,dest,bin) {
  if (!j.routeAt) j.routeAt=Date.now()
  if (Date.now()-j.routeAt>35000) {
    companionHubSunStopWalk(e,j)
    if (bin) { j.binDone=true; j.routeAt=0; return true }
    companionHubFarmNote(j,'상자에 닿지 않아 남은 물품은 소지 중'); return false
  }
  if (companionHubGoXZ && (!j.walking || Date.now()-j.walkAt>5000)) {
    j.walking=true; j.walkAt=Date.now()
    companionHubTry(()=>companionHubApproach(e,j,dest.x,dest.y,dest.z))
  }
  return true
}
function companionHubSunCraft(server,e,j,b,act) {
  if (companionHubSunLattice.test(String(b.id))) return companionHubSunPickGrape(e,j,b,act)
  let m = companionHubSunMachine(b), id = String(b.id)
  if (!m || m.state=='working' || (j.machine && id != 'society:'+j.machine)) return false
  let ready = m.state=='ready'
  if (j.jobs.indexOf(ready?'collect':'stock')<0 || m.state=='partial') return false
  if (j.cycle && !ready) {
    if (!companionHubCfg.sunStock || companionHubSunOrder.indexOf(id.split(':')[1])<0) return false
    if (!act) {
      let plan=j.plans && j.plans[[b.x,b.y,b.z].join(',')]
      return id=='society:tapper' || !!(plan && plan.id==id && j.limit[plan.key]>=plan.need)
    }
  }
  let machinePos=[b.x,b.y,b.z].join(',')
  if (id=='society:tapper') {
    if (!companionHubSunTapValid(e.level,b)) return false
    if (!ready) {
      if (!act) return true
      global.handleTapperRandomTick({block:b,level:e.level,server:server},false)
      if (companionHubSunMachine(e.level.getBlock(b.x,b.y,b.z)).state!='working') return false
      j.n.stock++
      return true
    }
  }
  let upgraded = String(b.properties.get('upgraded'))=='true'
  let setup = global.getArtisanMachineData(null,b,upgraded,companionHubSunStages(server,j.name))
  if (!setup || !setup.recipes) return false
  let recipes = setup.recipes
  if (ready) {
    let recipe = recipes.get(m.recipe)
    if (!recipe || !recipe.output || !recipe.output.length) return false
    if (!(companionHubFreeSlots(e)>=recipe.output.length)) { companionHubFarmNote(j,'완성품 넣을 빈 칸 필요'); return false }
    if (!act) return true
    let out = global.artisanHarvest(b,recipes,setup.stageCount,setup.outputMult,id=='society:cheese_press',true)
    let after = companionHubSunMachine(e.level.getBlock(b.x,b.y,b.z))
    if (!after || after.state!='empty' || !out || !out.length) { companionHubFarmNote(j,'기계 수거 상태 확인 실패'); return false }
    if (id=='society:crystalarium') {
      if (!j.crystals) j.crystals={}
      j.crystals[machinePos]=m.recipe
      if (upgraded && Math.random()<0.1) {
        let bonus=companionHubItemOk('society:pristine_'+m.recipe.split(':')[1],1)
        if (bonus) out.push(bonus)
      }
    }
    out.forEach(st => {
      companionHubSunRecord(e,j,st)
    })
    j.n.collect++
    return true
  }
  let need = setup.multipleInputs ? Number(setup.stageCount) : 1
  let plan=j.plans && j.plans[machinePos], batch=null
  if (j.cycle) {
    if (!plan || plan.id!=id || plan.need!=need || !(j.limit[plan.key]>=need)) return false
    let stacks=companionHubStacks(e).filter(s=>!s.isEmpty() && !s.nbt && String(s.id)==plan.key)
    if (!stacks.length || j.keep.indexOf(companionHubShort(plan.key))>=0) return false
    batch=stacks.filter(s=>companionHubSameItem(stacks[0],s))
    if (batch.reduce((n,s)=>n+Number(s.count),0)<need) return false
    if (!recipes.get(plan.key) && !(id=='society:loom' && recipes.get('#minecraft:wool') && stacks[0].hasTag('minecraft:wool'))) return false
  }
  let input = batch ? batch[0].copy() : companionHubStacks(e).find(s => {
    if (s.isEmpty() || Number(s.count)<need) return false
    let key = String(s.id)
    if (j.input && companionHubShort(key)!=j.input) return false
    // Milk is steamed instantly by the player. Only coffee uses the machine's timed batch.
    if (id=='society:espresso_machine' && key!='herbalbrews:ground_coffee') return false
    if (j.auto && !((id=='society:cheese_press' && key=='society:milk') || (id=='society:mayonnaise_machine' && key=='minecraft:egg'))) return false
    if (j.auto && (Number(s.count)<need+companionHubSunReserve() || s.nbt || j.keep.indexOf(companionHubShort(key))>=0)) return false
    return !!recipes.get(key) || (id=='society:loom' && recipes.get('#minecraft:wool') && s.hasTag('minecraft:wool'))
  })
  if (!input) { companionHubFarmNote(j,'한 묶음 분량의 맞는 재료 필요'); return false }
  if (!act) return true
  // The hopper variant returns the amount used and leaves the caller's stack alone.
  if (batch) input.setCount(need)
  let used = global.artisanInsert(b,input.copy(),e.level,recipes,setup.stageCount,setup.soundType,setup.multipleInputs,setup.hasTag,true,server)
  let after = companionHubSunMachine(e.level.getBlock(b.x,b.y,b.z))
  if (Number(used)!=need || !after || after.state!='working') { companionHubFarmNote(j,'기계 투입 상태 확인 실패'); return false }
  if (batch) {
    j.limit[plan.key]-=need
    let left=need
    for (let i=0;i<batch.length && left>0;i++) {
      let n=Math.min(left,Number(batch[i].count))
      batch[i].shrink(n); left-=n
    }
  } else input.shrink(need)
  j.n.stock++
  return true
}

// Scan a single floor in slices. Only exposed pack ores are valid dig targets.
let companionHubCaveOre=/^(?:minecraft:(?:deepslate_)?(?:coal|iron|copper|gold|lapis|redstone|diamond|emerald)_ore|(?:society:(?:deepslate_)?(?:iridium|sparkstone)|create:(?:deepslate_)?zinc|oreganized:(?:deepslate_)?(?:lead|silver))_ore|society:(?:(?:magma_|omni_)?geode_node|earth_crystal|fire_quartz|(?:stone|ice|sandstone|blackstone|end_stone)_boulder))$/
// Sunlit toplayerdf and chakyldf reserve Y 504 and up for the entrance (spawn Y 512).
function companionHubCaveFloor(p) {
  return p && companionHubDim(p)==companionHubCavern && p.y<504 && companionHubTry(()=>String(p.block.biomeId))!='society:cavern_top'
}
let companionHubCavePaused={}, companionHubCaveScan=null, companionHubCaveNextWalk=0
// v0.94.3: how many companions go down with the player (caveMax, 0 = any number). Whoever was following comes first;
// someone who only stood close by takes a place no follower needs. The player's own call always gets through.
let companionHubCaveCrew={}, companionHubCaveTold={}, companionHubCaveHaul={}
function companionHubCaveRoom(n) {
  let max=Number(companionHubCfg.caveMax||0)
  if (!(max>0) || companionHubCaveCrew[n]) return true
  let used=Object.keys(companionHubCaveCrew).length
  let following=companionHubStrs(companionHubCfg.following||[]).map(x=>x.toLowerCase())
  if (following.indexOf(n)<0) used+=following.filter(f=>!companionHubCaveCrew[f]).length
  return used<max
}
function companionHubCaveStay(name) {
  let n=String(name).toLowerCase()
  if (companionHubCaveTold[n]) return
  companionHubCaveTold[n]=true
  companionHubEvent({kind:'caveStay',name:String(name),max:Number(companionHubCfg.caveMax||0)})
}
// Everyone seen down there holds a place. A place is free again a minute after its owner was last seen.
function companionHubCaveCrewTick(server,dim) {
  if (dim!=companionHubCavern) { companionHubCaveCrew={}; companionHubCaveTold={}; return }
  let now=Date.now()
  companionHubCompanions(server).forEach(e=>{
    if (companionHubDim(e)==companionHubCavern) companionHubCaveCrew[companionHubName(e).toLowerCase()]=now
  })
  Object.keys(companionHubCaveCrew).forEach(n=>{ if (now-companionHubCaveCrew[n]>60000) delete companionHubCaveCrew[n] })
}
// v0.94.3: what a companion digs goes straight into its pockets, so show it: item bits and the pick-up sound at the
// companion, a short line above the hotbar, and one summary per companion after the trip.
let companionHubItemKeys={}
function companionHubItemText(id) {
  if (companionHubItemKeys[id]===undefined) companionHubItemKeys[id]=companionHubTry(()=>String(Item.of(companionHubFullId(id)).getDescriptionId())) || ''
  let key=companionHubItemKeys[id]
  return key ? {translate:key} : {text:id}
}
function companionHubItemsText(got,max) {
  let ids=Object.keys(got).sort((a,b)=>{
    let plain=x=>/^(?:.*(?:cobblestone|cobbled_deepslate)|(?:[a-z0-9_]+:)?(?:stone|deepslate|ice|sandstone|blackstone|end_stone|basalt))$/.test(x)?1:0
    return plain(a)-plain(b) || got[b]-got[a]
  })
  let out=[]
  ids.slice(0,max).forEach((id,i)=>{
    if (i) out.push({text:', '})
    out.push(companionHubItemText(id)); out.push({text:' ×'+got[id]})
  })
  if (ids.length>max) out.push({text:' 외 '+(ids.length-max)+'종'})
  return out
}
function companionHubCaveGot(server,e,got) {
  let ids=Object.keys(got)
  if (!ids.length) return
  let name=companionHubName(e), k=name.toLowerCase()
  let h=companionHubCaveHaul[k] || (companionHubCaveHaul[k]={name:name,got:{}})
  ids.forEach(id=>{h.got[id]=(h.got[id]||0)+got[id]})
  if (companionHubCfg.blockFx===false) return
  let at=Number(e.x).toFixed(2)+' '+(Number(e.y)+1).toFixed(2)+' '+Number(e.z).toFixed(2), inDim='execute in '+companionHubDim(e)+' run '
  companionHubTry(()=>server.runCommandSilent(inDim+'particle minecraft:item '+companionHubFullId(ids[0])+' '+at+' 0.2 0.3 0.2 0.03 8'))
  companionHubTry(()=>server.runCommandSilent(inDim+'playsound minecraft:entity.item.pickup neutral @a '+at+' 0.5 1.1'))
  let o=companionHubOwner(server)
  if (o) companionHubTry(()=>server.runCommandSilent('title '+String(o.username)+' actionbar '+JSON.stringify([{text:name+' + '}].concat(companionHubItemsText(got,3)))))
}
function companionHubCaveHaulReport(server) {
  let names=Object.keys(companionHubCaveHaul)
  if (!names.length) return
  let o=companionHubOwner(server)
  names.forEach(k=>{
    let h=companionHubCaveHaul[k]
    if (o) companionHubTry(()=>server.runCommandSilent('tellraw '+String(o.username)+' '+JSON.stringify([{text:'[허브] '+h.name+' 해골광산에서 캔 것 · ',color:'gray'}].concat(companionHubItemsText(h.got,8)))))
    companionHubEvent({kind:'caveHaul',name:h.name,got:h.got})
  })
  companionHubCaveHaul={}
}
function companionHubCaveWorking(n) {
  return companionHubStairs.some(j=>j.mode=='cavern' && j.name.toLowerCase()==n && (j.hit || j.q))
}
function companionHubCaveJoin(server) {
  let p=companionHubOwner(server)
  if (!p || companionHubDim(p)!=companionHubCavern) {
    companionHubCavePaused={}; companionHubCaveScan=null
    return
  }
  if (!companionHubCaveFloor(p) || companionHubCfg.caveMining===false) { companionHubCaveScan=null; return }
  let names=companionHubCfg.caveParty || companionHubCfg.following || []
  names.forEach(n=>{
    if (companionHubCavePaused[n] || companionHubStairs.some(j=>j.name.toLowerCase()==n)) return
    let e=companionHubByName(server,n)
    if (!e || companionHubLeader(server,n)!==p || companionHubDim(e)!=companionHubCavern ||
        Math.hypot(e.x-p.x,e.z-p.z)>32 || companionHubCompanyBusy(e,n)) return
    companionHubStairs.push({name:companionHubName(e),mode:'cavern',auto:true,follow:companionHubLabel(p),
      dim:companionHubCavern,y0:Math.floor(p.y),got:{},dug:0,i:0})
  })
}
function companionHubCaveCurrent(e) {
  return companionHubTry(()=>e.controller.getUserTaskChain().getCurrentTask())
}
function companionHubCaveOwn(cur,task) {
  return cur && task && (cur===task || companionHubTry(()=>cur.equals(task))===true)
}
function companionHubCaveRelease(j,e,leaving) {
  companionHubMineClear(j)
  let cur=e && companionHubCaveCurrent(e)
  if (companionHubCaveOwn(cur,j.routeTask) || (leaving && companionHubCaveOwn(cur,j.followTask) &&
      (companionHubCfg.following||[]).indexOf(j.name.toLowerCase())<0)) companionHubTry(()=>e.controller.cancelUserTask())
  j.routeTask=null; j.walk=null; j.routeTo=null; j.q=null
}
// One 15 x 15 x 4 survey per party. Publish a complete snapshot, then rest until
// the player moves or ore may have reappeared. Never load a chunk for a survey.
function companionHubCaveSurvey(p) {
  let s=companionHubCaveScan, x=Math.floor(p.x),y=Math.floor(p.y),z=Math.floor(p.z)
  if (!s || Math.abs(y-s.y)>2 || Math.hypot(x-s.x,z-s.z)>=5 ||
      (s.scan>=900 && companionHubTicks>=s.next)) {
    s=companionHubCaveScan={x:x,y:y,z:z,scan:0,targets:[]}
  }
  if (s.scan<900 && s.tick!=companionHubTicks) {
    s.tick=companionHubTicks
    for (let n=0;n<45 && s.scan<900;n++) {
      let i=s.scan++,a=s.x+i%15-7,c=s.z+Math.floor(i/15)%15-7,b=s.y+Math.floor(i/225)-1
      if (!p.level.hasChunk(a>>4,c>>4)) continue
      let full=String(p.level.getBlock(a,b,c).id)
      if (companionHubCaveOre.test(full)) s.targets.push({x:a,y:b,z:c,full:full})
    }
    if (s.scan>=900) s.next=companionHubTicks+80
  }
  return s.scan>=900?s:null
}
function companionHubCaveVisible(e,q) {
  let dx=q.x+0.5-e.x,dy=q.y+0.5-e.y-1.5,dz=q.z+0.5-e.z
  let steps=Math.ceil(Math.hypot(dx,dy,dz)*4)
  if (steps>18) return false
  for (let i=1;i<steps;i++) {
    let x=Math.floor(e.x+dx*i/steps),y=Math.floor(e.y+1.5+dy*i/steps),z=Math.floor(e.z+dz*i/steps)
    if (x==q.x && y==q.y && z==q.z) break
    if (companionHubFree(e.level,x,y,z)!='free') return false
  }
  return true
}
function companionHubCaveAllowed(e,p,q) {
  let level=e.level
  if (q.y>=504 || !level.hasChunk(q.x>>4,q.z>>4) || Math.abs(p.y-q.y)>3 || Math.abs(e.y-q.y)>3 ||
      companionHubProtected(companionHubCavern,q.x,q.y,q.z) || companionHubBuilt(companionHubCavern,q.x,q.y,q.z)) return false
  if ([e,p].some(a=>Math.floor(a.x)==q.x && Math.floor(a.z)==q.z && a.y>q.y)) return false
  let b=level.getBlock(q.x,q.y,q.z)
  if (String(b.id)!=q.full || !companionHubCaveOre.test(q.full)) return false
  if (companionHubPlacedCls && companionHubTry(()=>companionHubPlacedCls.get().contains(companionHubCavern,b.pos))) return false
  let open=false
  for (let i=0;i<6;i++) {
    let d=companionHubFaces[i],x=q.x+d[0],z=q.z+d[2]
    if (!level.hasChunk(x>>4,z>>4)) return false
    let id=String(level.getBlock(x,q.y+d[1],z).id)
    if (/:(water|lava|rope)$/.test(id)) return false
    if (/:(air|cave_air|cavern_air)$/.test(id)) open=true
  }
  return open
}
// Hub harvest is a direct block edit. Preserve the pack's daily regeneration marker.
function companionHubCaveRegen(level,b) {
  let map=companionHubTry(()=>level.persistentData.chunkParityMap)
  if (!map) return null
  let row=map[String(level.getChunkAt(b.pos).pos)]
  let types={frozen_caves:1,frozen_maelstrom:1,desert_caves:2,desert_fault:2,blackstone_caves:3,umbra_barrens:4}
  if (!row || row.toggleBit==null) return null
  return {type:String(types[String(b.biomeId).split(':')[1]]||0),chunkbit:String(row.toggleBit)}
}
function companionHubCaveMine(server,j,e,p) {
  let n=j.name.toLowerCase(), tick=companionHubTicks
  if (!companionHubCaveFloor(p) || companionHubDim(e)!=j.dim || companionHubCfg.caveMining===false ||
      (j.auto && ((companionHubCfg.caveParty || companionHubCfg.following || []).indexOf(n)<0 || companionHubLeader(server,n)!==p)))
    return companionHubStairsEnd(server,j,'done','자동 채굴 종료')
  let cur=companionHubCaveCurrent(e), following=cur && companionHubFollowCls && cur instanceof companionHubFollowCls
  let walking=companionHubCaveOwn(cur,j.routeTask)
  // A guard, a new player task or an escape always wins, even mid-swing.
  if ((!following && !walking && companionHubBusy(e)!==false) || companionHubCompanyBusy(e,n) ||
      Date.now()-(companionHubEscapes[j.name]||0)<1600) {
    if (j.hit || j.q) companionHubCaveRelease(j,e,false)
    return true
  }
  let d=companionHubDist(e,p), floor=Math.abs(e.y-p.y)<=3 && e.y<504
  let ready=floor && d<=10 && companionHubTry(()=>p.onGround())!==false && companionHubTry(()=>e.onGround())!==false
  let target=j.hit || j.q
  if (target && (!ready || Math.abs(target.y-p.y)>3 || Math.hypot(target.x+0.5-p.x,target.z+0.5-p.z)>10)) {
    companionHubCaveRelease(j,e,false)
    j.survey=null
    return true
  }
  if (j.hit) {
    if (!companionHubCaveVisible(e,j.hit) || (j.hit.t+1>=j.hit.ticks && companionHubFreeSlots(e)===0)) { companionHubMineClear(j); return true }
    return companionHubMineHit(server,e,j,p)
  }
  if (!j.q) {
    if (floor && !following && d>Number(companionHubCfg.followDistance||4)+1 &&
        tick>=companionHubCaveNextWalk && tick>=(j.followAt||0) && companionHubFollowCls) {
      let task=new companionHubFollowCls(j.follow,Math.max(2,Number(companionHubCfg.followDistance||4)))
      if (companionHubSoftWalk(e,task,'indoors')) {
        e.controller.runUserTask(task)
        j.followTask=task; j.followAt=tick+40
        companionHubFollowMine[companionHubUuid(e)||n]=task
        companionHubCaveNextWalk=tick+10
      }
      return true
    }
    if (!ready || d>8 || tick<(j.retry||0)) return true
    j.y0=Math.floor(p.y)
    let s=companionHubCaveSurvey(p)
    if (!s) return true
    if (j.survey!==s) {
      j.survey=s
      j.targets=s.targets.slice()
      let score=t=>Math.hypot(t.x+0.5-e.x,t.z+0.5-e.z,t.y-e.y)+(/_boulder$/.test(t.full)?12:t.full.indexOf('coal')>=0?6:0)
      j.targets.sort((a,b)=>score(a)-score(b))
    }
    if (!j.targets.length) return true
    if (companionHubFreeSlots(e)===0) {
      // v0.94.3: it used to stop digging without a word (12-22 Steve went down with full pockets)
      j.full=(j.full||0)+1
      if (j.full>=5 && !companionHubCaveTold['full '+n]) {
        companionHubCaveTold['full '+n]=true
        companionHubTell(server,'§7[허브] '+j.name+': 주머니가 꽉 차서 광석을 캐지 못하고 있어요§r')
      }
      j.retry=tick+40; return true
    }
    j.full=0
    if (companionHubMiningPick(e).tier<0) { j.retry=tick+40; return true }
    // Limit expensive face checks and path starts even in a room packed with boulders.
    for (let i=0;i<3 && j.targets.length;i++) {
      let q=j.targets.shift()
      if (companionHubStairs.some(o=>{ let t=o.hit||o.q; return o!==j && o.dim==j.dim && t && t.x==q.x && t.y==q.y && t.z==q.z })) continue
      if (!companionHubCaveAllowed(e,p,q)) continue
      let block=e.level.getBlock(q.x,q.y,q.z)
      if (!companionHubTry(()=>companionHubCaveRegen(e.level,block))) continue
      let ore=companionHubOreDrop[companionHubShort(q.full).replace(/^deepslate_/,'')]
      let tier=ore?ore[1]:0
      j.pick=companionHubMiningPick(e,tier)
      if (j.pick.tier<tier) continue
      if (companionHubTry(()=>block.blockState.requiresCorrectToolForDrops() && !j.pick.stack.isCorrectToolForDrops(block.blockState))) {
        j.pick=companionHubMiningPick(e,3)
        if (!j.pick.stack || companionHubTry(()=>j.pick.stack.isCorrectToolForDrops(block.blockState))!==true) continue
      }
      j.q=q; break
    }
    if (!j.q) return true
  }
  let q=j.q
  if (!companionHubCaveVisible(e,q)) {
    if (!j.walk) {
      if (tick<companionHubCaveNextWalk) return true
      companionHubCaveNextWalk=tick+5
      j.walk={at:Date.now()}
      companionHubTry(()=>companionHubApproach(e,j,q.x,Math.floor(e.y),q.z))
      if (j.routeTo) return true
    }
    if (walking && Date.now()-j.walk.at<6000 && String(e.level.getBlock(q.x,q.y,q.z).id)==q.full) return true
    companionHubCaveRelease(j,e,false)
    return true
  }
  companionHubCaveRelease(j,e,false)
  if (!companionHubCaveAllowed(e,p,q) || companionHubFreeSlots(e)===0 || j.pick.stack.isEmpty()) return true
  if (following) companionHubTry(()=>e.controller.cancelUserTask())
  companionHubMineBegin(e.level,e,j,q.x,q.y,q.z,companionHubShort(q.full),null)
  j.hit.full=q.full
  return true
}
// Record trips by companion, including cross-dimension recalls.
let companionHubSunTrips={}
let companionHubMineGoods=/^(?:(?:[a-z0-9_]+:)?(?:raw_[a-z_]+|[a-z_]+_(?:ore|ingot|nugget|geode|geode_node|shard))|coal|diamond|emerald|redstone|lapis_lazuli|quartz|amethyst_shard|flint|bone|rotten_flesh|gunpowder|spider_eye|string|society:(?:geode|earth_crystal|fire_quartz|sparkstone|iridium|spinel))$/
// all = the pockets are tidied like "put everything away": tools, armor and food stay. The backpack only gives up mine goods.
function companionHubReturnStacks(e,keep,all) {
  let rows=[]
  let add=(st,h,i)=>{
    if (!st || st.isEmpty() || st.nbt) return
    let id=companionHubShort(st.id)
    if (keep.indexOf(id)<0 && (companionHubMineGoods.test(id) || (all && !h && !companionHubKeep(st) && !companionHubIsPack(st))))
      rows.push({st:st,id:id,h:h,i:i})
  }
  companionHubStacks(e).forEach(st=>add(st,null,-1))
  let h=companionHubTry(()=>companionHubPackInv(e))
  if (h) for (let i=0;i<Number(h.getSlots());i++) add(h.getStackInSlot(i),h,i)
  return rows
}
function companionHubPullRow(row,n) {
  return row.h ? row.h.extractItem(row.i,n,false) : row.st.split(n)
}
function companionHubReturnRest(e,row,part) {
  if (!part || part.isEmpty()) return
  if (row.h) part=row.h.insertItem(row.i,part,false)
  if (part && !part.isEmpty()) companionHubStash(e,[part])
}
function companionHubReturnSmelt(e,j,rows) {
  let ore=rows.filter(r=>/^raw_(iron|gold|copper)$/.test(r.id)).sort((a,b)=>Number(b.st.count)-Number(a.st.count))[0]
  if (!ore) return 0
  let be=companionHubFreeFurnace(e,ore.id,true)
  if (!be) return 0
  let p=be.getBlockPos(), fuel=be.getItem(1)
  let coal=rows.find(r=>r.id=='coal')
  let available=fuel.isEmpty()?0:Math.floor(companionHubFuelOf(fuel.id)*Number(fuel.count)/200)
  let n=Math.min(64,Number(ore.st.count))
  if (!available && fuel.isEmpty() && !coal && j.keep.indexOf('coal')<0 && companionHubCfg.fuelFromChests!==false) {
    for (let k=0;k<j.boxes.length && !coal;k++) {
      let chest=j.boxes[k].be
      for (let i=0;i<Number(chest.getContainerSize());i++) {
        let s=chest.getItem(i)
        if (!s.isEmpty() && String(s.id)=='minecraft:coal' && !s.nbt) { coal={st:s,be:chest}; break }
      }
    }
  }
  if (fuel.isEmpty() && coal) {
    let part=companionHubPullRow(coal,Math.min(Number(coal.st.count),Math.ceil(n/8)))
    if (!part || part.isEmpty()) return 0
    available=Number(part.count)*8
    be.setItem(1,part)
    if (coal.be) coal.be.setChanged()
  }
  if (available<1) return 0
  let part=companionHubPullRow(ore,Math.min(n,available))
  if (!part || part.isEmpty()) return 0
  n=Number(part.count)
  be.setItem(0,part); be.setChanged()
  companionHubSmelts.push({name:j.name,item:ore.id,n:n,loaded:n,x:p.getX(),y:p.getY(),z:p.getZ(),
    dim:companionHubDim(e),state:'loaded',loadedAt:Date.now(),ready:false,checkAt:0,fromCavern:true})
  return n
}
function companionHubReturnStore(e,j,rows) {
  let groups=companionHubChestGroups(e.level,j.boxes), n=0
  if (!groups.length) return 0
  j.room=companionHubWarehouse(e.level,j,groups)
  rows.forEach(r=>{
    let part=companionHubPullRow(r,Number(r.st.count))
    if (!part || part.isEmpty()) return
    try { n+=companionHubStoreStack(e,j,part,r.id,groups) }
    finally { companionHubReturnRest(e,r,part) }
  })
  return n
}
function companionHubSunReturnReport(server,name,smelt,stored) {
  companionHubTell(server,'§7[허브] '+name+' 광산 복귀 · 화로 '+smelt+'개 · 상자 '+stored+'개 · 남은 물건은 소지 중§r')
  companionHubEvent({kind:'mineReturn',name:name,smelt:smelt,stored:stored})
}
function companionHubSunReturn(server) {
  if (!companionHubCfg.packSkills || !companionHubCfg.sunReturn) { companionHubSunTrips={}; return }
  let now=Date.now()
  companionHubNearby(server).forEach(e=>{
    let name=companionHubName(e), k=name.toLowerCase(), dim=companionHubDim(e)
    if (dim==companionHubCavern) { companionHubSunTrips[k]={at:now}; return }
    let trip=companionHubSunTrips[k]
    if (!trip || dim!='minecraft:overworld') return
    if (now-trip.at>900000) { delete companionHubSunTrips[k]; return }
    if (!companionHubSunBase(dim,e.x,e.y,e.z) || companionHubHandsBusy(k) || now<(trip.next||0)) return
    let follower=companionHubStrs(companionHubCfg.following||[]).indexOf(k)>=0, all=!trip.goods
    if (companionHubBusy(e) && !follower) return
    trip.next=now+15000
    let keep=companionHubStrs((companionHubCfg.jobItems||{})[k]||[])
    let rows=companionHubReturnStacks(e,keep,all)
    if (!rows.length) { delete companionHubSunTrips[k]; return }
    let j={name:name,keep:keep}
    j.boxes=companionHubSunShared(e,j,companionHubCfg.chestSigns===false?10:32,'delivery')
    let smelt=0
    if (companionHubCfg.sunSmelt) {
      for (let i=0;i<3;i++) {
        let n=companionHubReturnSmelt(e,j,rows)
        if (!n) break
        smelt+=n
        rows=companionHubReturnStacks(e,keep,all)
      }
    }
    if (!smelt && !j.boxes.length) return
    let stored=companionHubReturnStore(e,j,rows)
    delete companionHubSunTrips[k]
    // v0.94.3: a follower walks to the chests too and comes back after it (12-22: all five put 0 away and kept following)
    if (j.nextChest) {
      let left={}
      companionHubReturnStacks(e,keep,all).forEach(r=>{left[r.id]=(left[r.id]||0)+Number(r.st.count)})
      let items=Object.keys(left).map(id=>[id,left[id]])
      if (items.length) {
        companionHubStores.push({mine:true,follower:follower,mode:'store',id:now,name:name,items:items,left:left,smelt:smelt,stored:stored,
          chest:j.nextChest,moved:{},origin:{x:e.x,y:e.y,z:e.z,dim:dim},until:now+180000})
        return
      }
    }
    companionHubSunReturnReport(server,name,smelt,stored)
  })
}
// Match the pack's ocean/beach, river and fresh-water tables at a real bank.
function companionHubSunBank(level,j,x,y,z) {
  if (j.bank || y>j.box[4] || String(level.getBlock(x,y+1,z).id)!='minecraft:air') return
  let wet=0
  for (let dx=-2;dx<=2;dx++) for (let dz=-2;dz<=2;dz++)
    if (level.hasChunk((x+dx)>>4,(z+dz)>>4) && String(level.getBlock(x+dx,y,z+dz).id)=='minecraft:water') wet++
  if (wet<6) return
  let bank=[[1,0],[-1,0],[0,1],[0,-1]].some(d=>{
    let a=x+d[0], b=z+d[1]
    return [y+1,y].some(h=>companionHubStandable(level,a,h,b) && !companionHubLavaNear(level,a,h,b))
  })
  if (!bank) return
  let block=level.getBlock(x,y,z)
  let tags=companionHubTry(()=>String(level.getBiome(block.pos).tags().map(t=>t.location()).toList())) || String(block.biomeId)
  j.bank=/ocean|beach/.test(tags)?'Ocean':/river/.test(tags)?'River':'Fresh'
  j.water=wet
}
// One shared, bounded survey, one x slice per pass. Never walk or mutate during a survey.
// Read the current server's FTB team, never the client's map or another save.
// Cache coordinates only. Negative block coordinates use floor division.
let companionHubSunLand=null, companionHubSunFields={}, companionHubSunClaimWarn=0
// Per-save coordinates only. Never cache permissions, readiness or entity handles.
let companionHubSunSites=[], companionHubSunWorld=null
function companionHubSunRemember(server,land,v,found) {
  if (!land.team || !v.areaKey || v.areaKey=='base') return
  let site=companionHubSunSites.find(r=>r.team==land.team && r.x==v.x && r.y==v.y && r.z==v.z)
  if (found && !site) {
    site={team:land.team,x:v.x,y:v.y,z:v.z,miss:0}
    companionHubSunSites.push(site)
    if (companionHubSunSites.length>64) companionHubSunSites.shift()
  } else if (found && site.miss) site.miss=0
  else if (!found && site) {
    if (++site.miss>=3) { companionHubSunSites.splice(companionHubSunSites.indexOf(site),1); site=null }
  } else { v.remembered=!!site; return }
  v.remembered=!!site
  companionHubTry(()=>server.persistentData.putString('companionHubSunSites',JSON.stringify(companionHubSunSites)))
}
function companionHubSunClaims(p,refresh,server) {
  if (companionHubSunWorld!==server) {
    companionHubSunWorld=server; companionHubSunLand=null
    let rows=companionHubTry(()=>JSON.parse(String(server.persistentData.getString('companionHubSunSites'))))
    companionHubSunSites=Array.isArray(rows)?rows.slice(-64).filter(r=>r && typeof r.team=='string' &&
      [r.x,r.y,r.z,r.miss].every(n=>typeof n=='number' && isFinite(n) && Math.floor(n)==n) && r.y>=-64 && r.y<=320):[]
  }
  let now=Date.now(), owner=companionHubUuid(p), old=companionHubSunLand
  if (!refresh && old && old.owner==owner && now-old.at<5000) return old
  let land={at:now,owner:owner,ours:{},other:{},areas:[]}
  let base=companionHubNums(companionHubCfg.sunBase || [])
  try {
    let manager=Java.loadClass('dev.ftb.mods.ftbchunks.api.FTBChunksAPI').api().getManager()
    let team=String(manager.getOrCreateData(p).getTeam().getTeamId())
    land.team=team
    let actors=[p].concat(companionHubNearby(server).filter(e=>companionHubDim(e)=='minecraft:overworld'))
    let chunks=companionHubJList(manager.getAllClaimedChunks()).toArray()
    for (let i=0;i<chunks.length;i++) {
      let chunk=chunks[i], pos=chunk.getPos()
      let dim=String(typeof pos.dimension=='function'?pos.dimension():pos.dimension)
      if (!/minecraft:overworld(?:\]|$)/.test(dim)) continue
      let cx=Number(typeof pos.x=='function'?pos.x():pos.x), cz=Number(typeof pos.z=='function'?pos.z():pos.z), key=cx+','+cz
      if (!isFinite(cx) || !isFinite(cz)) continue
      if (String(chunk.getTeamData().getTeam().getTeamId())!=team) { land.other[key]=true; continue }
      land.ours[key]=true
      if (!p.level.hasChunk(cx,cz)) continue
      let x=cx*16+8, z=cz*16+8
      let y0=base.length==3?Math.floor(base[1]):64, seen={}
      // Disjoint eight-block floors, including negative heights.
      let add=h=>{
        let y=y0+8*Math.floor((Math.floor(h)-y0+4)/8)
        if (seen[y] || y< -64 || y>320) return
        seen[y]=true
        let known=companionHubSunSites.some(r=>r.team==team && r.x==x && r.y==y && r.z==z)
        land.areas.push({key:y==y0?key:key+'@'+y,x:x,y:y,z:z,known:known})
      }
      add(y0)
      if (base.length!=3 || Math.hypot(x-base[0],z-base[2])>96) add(p.y)
      companionHubSunSites.forEach(r=>{ if (r.team==team && r.x==x && r.z==z) add(r.y) })
      actors.forEach(a=>{ if (Math.hypot(a.x-x,a.z-z)<=32) add(a.y) })
      let primary=companionHubSunFields[key]
      if (primary && primary.above) add(y0+8)
    }
  } catch (err) {
    land.areas=[]; land.ours={}
    if (now-companionHubSunClaimWarn>300000) {
      companionHubSunClaimWarn=now
      console.log('Companion Hub FTB Chunks survey unavailable: '+err)
    }
  }
  if (!land.areas.length && base.length==3 && Math.hypot(p.x-base[0],p.z-base[2])>12 &&
      p.level.hasChunk(base[0]>>4,base[2]>>4)) land.areas.push({key:'base',x:Number(base[0]),y:Number(base[1]),z:Number(base[2])})
  if (!old || old.owner!=owner || old.team!=land.team) { companionHubSunFields={}; companionHubSunView=null; companionHubSunScan=null }
  Object.keys(companionHubSunFields).forEach(k=>{
    if (!land.areas.some(a=>a.key==k && a.y==companionHubSunFields[k].y)) delete companionHubSunFields[k]
  })
  companionHubSunLand=land
  return land
}
function companionHubSunAllowed(level,j,x,z) {
  let key=(x>>4)+','+(z>>4)
  if (level.hasChunk(x>>4,z>>4)===false) return false
  let land=companionHubSunLand
  if (!j.survey && !j.auto && !j.areaKey) return !(land && land.other[key])
  if (j.areaKey && j.areaKey!='base') return !!(land && land.ours[key] && key==j.areaKey.split('@')[0])
  if (!land) return true
  if (land.other[key]) return false
  return !(land.ours[key] && (j.survey || j.auto))
}
function companionHubSunSurvey(server) {
  let p = companionHubOwner(server), now = Date.now()
  if (!p || !companionHubCfg.packSkills || companionHubCfg.sunlitSurvey!==true || companionHubDim(p)!='minecraft:overworld') {
    companionHubSunView=null; companionHubSunScan=null; companionHubSunFields={}; companionHubSunLand=null; return
  }
  let level=p.level, x=Math.floor(p.x), y=Math.floor(p.y), z=Math.floor(p.z)
  let land=companionHubSunClaims(p,false,server), j=companionHubSunScan
  if (j && (now-j.started>30000 || (j.areaKey && !land.areas.some(a=>a.key==j.areaKey && a.y==j.y)))) j=null
  if (!j) {
    let local=companionHubSunView
    let area=null, oldest=Infinity
    if (local && now-local.at<13000 && (Math.hypot(x-local.x,z-local.z)<6 || now-local.at<6000)) {
      land.areas.forEach(a=>{
        let at=(companionHubSunFields[a.key]||{}).at || 0
        // Revisit known farms sooner, without starving unvisited claims.
        let score=(at || now-60000)-(a.known?12000:0)
        if (at<now-12000 && score<oldest) { oldest=score; area=a }
      })
      if (!area) return
      x=area.x; y=area.y; z=area.z
    }
    let key=area?area.key:'', r=key && key!='base'?8:12, end=r==8?7:12
    j={ survey:true, areaKey:key, started:now, x:x,y:y,z:z, box:[x-r,y-4,z-r,x+end,y+3,z+end], sx:x-r,
      jobs:['harvest','fruit','collect'], cells:[], water:0, bins:0 }
    companionHubSunScan=j
  }
  if (!companionHubFarmScan(p,j)) return
  companionHubSunScan=null
  let v={areaKey:j.areaKey,at:now,x:j.x,y:j.y,z:j.z,dim:companionHubDim(p),box:j.box,harvest:0,fruit:0,dry:0,
    feed:0,pet:0,shear:0,produce:0,milk:0,ready:0,working:0,partial:0,empty:{},finished:{},bins:j.bins,water:j.water,bank:j.bank || '',
    season:companionHubTry(()=>String(global.getSeasonFromLevel(level))) || companionHubSeason(level),
    rain:!!level.isRaining(),night:Number(level.getDayTime())%24000>=13000,fish:0}
  let emptyMachines={}
  j.cells.forEach(c=>companionHubTry(()=>{
    if (!companionHubSunAllowed(level,j,c[0],c[2])) return
    let b=level.getBlock(c[0],c[1],c[2])
    if (c[3]=='land') {
      let crop=companionHubCropAt(level.getBlock(c[0],c[1]+1,c[2]))
      if (crop && crop.ripe) v.harvest++
      let moisture=b.properties.get('moisture')
      if (moisture!=null && Number(moisture)<7 && !(v.rain && companionHubTry(()=>level.isRainingAt(b.pos.above())))) v.dry++
    } else if (c[3]=='melon') v.harvest++
    else if (c[3]=='fruit' && Number(b.properties.get('age'))>=7) v.fruit++
    else if (c[3]=='artisan') {
      if (companionHubSunLattice.test(String(b.id))) {
        if (companionHubSunGrape(b)) { v.fruit++; v.finished.lattice=(v.finished.lattice||0)+1 }
        return
      }
      let m=companionHubSunMachine(b), key=String(b.id).split(':')[1]
      if (key=='tapper' && !companionHubSunTapValid(level,b)) return
      if (m && m.state=='empty') { v.empty[key]=(v.empty[key]||0)+1; emptyMachines[key]=b }
      else if (m) { v[m.state]++; if (m.state=='ready') v.finished[key]=(v.finished[key]||0)+1 }
    }
  }))
  let checked=companionHubTry(()=>{ companionHubSunAnimals(level,j,v); return true })
  if (j.areaKey && j.areaKey!='base') {
    v.above=!!j.above
    if (!level.hasChunk(j.x>>4,j.z>>4)) return
    if (checked) companionHubSunRemember(server,land,v,!!(j.cells.length || v.livestock))
  }
  if ((v.shear || v.milk) && companionHubCfg.sunPantry) companionHubTry(()=>{
    let sources=companionHubSunToolSources(p,j)
    v.tools={}
    Object.keys(companionHubBarnTools).forEach(k=>{
      v.tools[k]=sources.filter(r=>r.id==companionHubBarnTools[k]).map(r=>r.key)
    })
  })
  if (v.water>=6 && v.season) {
    let seen={}
    companionHubArr(companionHubTry(()=>global[v.season+v.bank])).forEach(f=>{
      if (!!f.night==v.night && (!f.requiresRain || v.rain) && (!f.requiresClear || !v.rain)) seen[String(f.fish)]=true
    })
    v.fish=Object.keys(seen).length
  }
  if (companionHubCfg.sunStock && Object.keys(emptyMachines).length) companionHubTry(()=>{
    let supply={}, pantry={}
    companionHubNearby(server).forEach(e=>{
      if (companionHubDim(e)!=v.dim || Math.hypot(e.x-j.x,e.y-j.y,e.z-j.z)>96) return
      companionHubStacks(e).forEach(s=>{ if (!s.isEmpty() && !s.nbt) supply[String(s.id)]=true })
    })
    if (companionHubCfg.sunPantry) {
      companionHubSunShared(p,j,48,true,j).forEach(c=>{
        for (let i=0;i<Number(c.be.getContainerSize());i++) {
          let s=c.be.getItem(i)
          if (!s || s.isEmpty() || s.nbt) continue
          let id=String(s.id)
          pantry[id]=(pantry[id]||0)+Number(s.count)
          supply[id]=true
        }
      })
    }
    v.stockable={}; v.inputs={}
    Object.keys(emptyMachines).forEach(k=>{
      if (companionHubSunOrder.indexOf(k)<0) return
      if (k=='tapper') { v.stockable[k]=true; return }
      let b=emptyMachines[k], setup=global.getArtisanMachineData(null,b,String(b.properties.get('upgraded'))=='true',{has:()=>false})
      if (!setup || !setup.recipes) return
      let need=setup.multipleInputs?Number(setup.stageCount):1
      v.inputs[k]=[]
      Object.keys(supply).forEach(id=>{
        if (k=='espresso_machine' && id!='herbalbrews:ground_coffee') return
        if (!setup.recipes.get(id) && !(k=='loom' && /_wool$/.test(id) && setup.recipes.get('#minecraft:wool'))) return
        let minimum=need+companionHubSunReserve()
        if (pantry[id]>=minimum) v.stockable[k]=true
        v.inputs[k].push([companionHubShort(id),Math.max(0,minimum-1-(pantry[id]||0))])
      })
    })
  })
  if (j.areaKey) companionHubSunFields[j.areaKey]=v
  else companionHubSunView=v
}
function companionHubFarmKey(c) {
  return c[3]=='animal' ? 'animal:'+c[5] : c[0]+','+c[1]+','+c[2]+','+c[3]
}
function companionHubSunRefresh(e,j,c) {
  if (c[3]!='animal') return
  let a=c[4]
  c[0]=Math.floor(a.x); c[1]=Math.floor(a.y); c[2]=Math.floor(a.z)
}
`;

