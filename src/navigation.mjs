// Embedded in the KubeJS relay. Keep this compatible with the pack's Rhino runtime.
export const NAVIGATION = String.raw`// Server-side, short-range recovery. Keep the original PlayerEngine task in charge of long walks.
let companionHubVines = /(?:^|[:_/])(?:lattice|trellis|grapevine|grape_bush|hops_crop|vine|vines|cobweb)(?:_|$)/
let companionHubFurniture = /(?:^|[:_/])(?:loom|armchair|chair|sofa|couch|stool|table|desk|bench|cabinet|drawer|counter|shelf|bookshelf|wardrobe|nightstand|dresser|rack|sink|piano|barrel|chest|crate|furnace|smoker|planter|keg|press|cask|machine|maker|crystalarium|dehydrator|preserves_jar|worm_farm|tapper|shipping_bin|mushroom_log|trough|feeder|grabber|petter|hopper)(?:_|$)/
function companionHubFixture(id) {
  return companionHubFurniture.test(id) || companionHubVines.test(id) || /^(fantasyfurniture|refurbished_furniture|cluttered):/.test(id)
}
function companionHubRoadblock(id) {
  return companionHubFixture(id) || /(?:^|[:_/])(?:fence|gate|wall|door|trapdoor|bed|ladder|crop|crops|bush|wheat|carrots|beetroots|potatoes|bamboo|sugar_cane|nether_portal|end_portal|scaffolding)$/.test(id)
}
// 0 = blocked/unknown, 1 = empty, 2 = walkable support. Never ask the game to generate a chunk.
function companionHubTerrain(level,x,y,z) {
  if (companionHubTry(() => level.hasChunk(x >> 4,z >> 4)) === false) return 0
  let b = level.getBlock(x,y,z), id = String(b.id), st = b.blockState
  if (st.isAir()) return 1
  if (companionHubPassage(b) && (companionHubGateProps(b)||{}).open=='true') return 1
  if (companionHubDanger(b) || companionHubOddIds[id] || companionHubRoadblock(id) || /:(?:water|lava|bubble_column)$/.test(id)) return 0
  if (companionHubTry(() => !st.getFluidState().isEmpty()) === true) return 0
  let shape = companionHubTry(() => st.getCollisionShape(level,b.pos))
  if (!shape) return 0
  if (shape.isEmpty()) return 1
  let box = companionHubTry(() => shape.bounds())
  if (box && box.maxY<=0.125 && /(?:_carpet|:snow)$/.test(id)) return 1
  if (box && (box.maxY > 1.001 || box.maxY < 0.49 || box.minX > 0.29 || box.maxX < 0.71 || box.minZ > 0.29 || box.maxZ < 0.71)) return 0
  return 2
}
function companionHubFloorTest(level) {
  let cache = {}
  return (x,y,z) => {
    let key = x+','+y+','+z
    if (cache[key] === undefined) cache[key] = companionHubTerrain(level,x,y,z)
    return cache[key]
  }
}
function companionHubStandable(level,x,y,z,cell) {
  if (!cell) cell = (a,b,c) => companionHubTerrain(level,a,b,c)
  return cell(x,y-1,z) == 2 && cell(x,y,z) == 1 && cell(x,y+1,z) == 1
}
let companionHubAxes = [[1,0],[-1,0],[0,1],[0,-1]]
function companionHubNextFloor(level,p,x,z,cell,drop) {
  let y = p[1]
  if (companionHubStandable(level,x,y,z,cell)) return y
  if (cell(x,y,z) == 2 && cell(p[0],y+2,p[2]) == 1 && companionHubStandable(level,x,y+1,z,cell)) return y+1
  if (cell(x,y+1,z) != 1) return null
  for (let k = 1; k <= drop && cell(x,y+1-k,z) == 1; k++) {
    if (companionHubStandable(level,x,y-k,z,cell)) return y-k
  }
  return null
}
function companionHubExit(level,x,y,z) {
  let cell = companionHubFloorTest(level), p = [x,y,z]
  if (companionHubStandable(level,x,y,z,cell) && !companionHubLavaNear(level,x,y,z)) return [x+0.5,y,z+0.5]
  for (let i=0;i<4;i++) {
    let a = x+companionHubAxes[i][0], c = z+companionHubAxes[i][1]
    let b = companionHubNextFloor(level,p,a,c,cell,1)
    if (b !== null && !companionHubLavaNear(level,a,b,c)) return [a+0.5,b,c+0.5]
  }
  return null
}
// v0.164.0: magma only hurts the feet that stand on it, and not at all while sneaking: floor for a crossing with no way round.
function companionHubMagma(level,x,y,z) {
  return companionHubTry(() => level.hasChunk(x >> 4,z >> 4)) !== false && String(level.getBlock(x,y,z).id)=='minecraft:magma_block'
}
function companionHubMagmaCell(level,cell) {
  return (x,y,z) => cell(x,y,z) || (companionHubMagma(level,x,y,z) ? 2 : 0)
}
// A bounded best-first search over actual feet positions. No diagonal corner cutting, digging or bridging.
// v0.164.0 more: {magma} may cross magma (never ends on it), {drop} may go down that many blocks at once (no fall damage: soft landing).
function companionHubRoute(level,start,t,perched,retry,more) {
  let cell = companionHubFloorTest(level), open = [], seen = {}, best = null, lava = {}
  let magma = more && more.magma, deep = more && more.drop || 0
  if (magma) cell = companionHubMagmaCell(level,cell)
  // A retry may plan through a usable entrance. The actual movement step still waits
  // for the gate handler to open it and rechecks collision before crossing.
  if (retry && companionHubCfg.gateHand!==false) {
    let terrain=cell, doors={}
    cell=(x,y,z)=>{
      let v=terrain(x,y,z)
      if (v!=0) return v
      let k=x+','+y+','+z
      if (doors[k]===undefined) {
        doors[k]=0
        if (!level.hasChunk(x>>4,z>>4)) return 0
        let b=level.getBlock(x,y,z)
        if (companionHubPassage(b) && !companionHubButterfly(String(level.dimension),x,y,z,0)) {
          let pr=companionHubGateProps(b)
          if (pr && pr.open=='false' && pr.powered!='true') doors[k]=1
        }
      }
      return doors[k]
    }
  }
  let hot = p => {
    for (let a=p[0]-1;a<=p[0]+1;a++) for (let c=p[2]-1;c<=p[2]+1;c++) for (let b=p[1]-1;b<=p[1]+1;b++) {
      let k=a+','+b+','+c
      if (lava[k]===undefined) lava[k]=level.hasChunk(a>>4,c>>4)===false || companionHubLavaAt(level,a,b,c)
      if (lava[k]) return true
    }
    return false
  }
  let dist = p => Math.hypot(p[0]+0.5-t[0], p[2]+0.5-t[2], t[1] == null ? 0 : (p[1]-t[1])*0.7)
  let d0 = dist(start)
  let near=retry && d0<6 && companionHubBehindWall({level:level,x:start[0]+0.5,y:start[1],z:start[2]+0.5},t)
  let push = (p,prev) => {
    let k = p.join(','), steps = prev ? prev.steps+1 : 0
    if (steps==1 && retry && retry.avoid[k]) return
    if (seen[k] !== undefined && seen[k] <= steps) return
    seen[k] = steps
    let d = dist(p)
    open.push({p:p,prev:prev,steps:steps,d:d,score:d*1.4+steps})
  }
  push(start,null)
  for (let n=0; n<(retry || more?128:72) && open.length; n++) {
    let idx = 0
    for (let q=1;q<open.length;q++) if (open[q].score < open[idx].score) idx=q
    let node = open.splice(idx,1)[0], p = node.p
    if (node.steps && hot(p)) continue
    let onMagma = magma && node.steps && companionHubMagma(level,p[0],p[1]-1,p[2])
    // A safe position beside a workstation may be farther away than the other side of its wall.
    if (near && node.steps && Math.hypot(p[0]+0.5-t[0],p[2]+0.5-t[2])<=2.8 &&
        (t[1]==null || Math.abs(p[1]-t[1])<=2) && companionHubStandable(level,p[0],p[1],p[2]) &&
        !companionHubBehindWall({level:level,x:p[0]+0.5,y:p[1],z:p[2]+0.5},t)) { best=node; break }
    if (node.steps && !onMagma && (perched || node.d < d0-0.45) && (!best || node.d < best.d)) best = node
    if (best && (best.d < 0.85 || best.d <= d0-4)) break
    if (node.steps >= 11) continue
    for (let i=0;i<4;i++) {
      let x = p[0]+companionHubAxes[i][0], z = p[2]+companionHubAxes[i][1]
      if (Math.abs(x-start[0]) > 7 || Math.abs(z-start[2]) > 7) continue
      let y = companionHubNextFloor(level,p,x,z,cell,deep || (!node.steps && perched ? 2 : 1))
      if (y !== null) push([x,y,z],node)
    }
  }
  let path = []
  while (best && best.prev) { path.unshift(best.p); best = best.prev }
  return path
}
// Aim at a free standing place within arm's reach, not at the machine or crop itself.
function companionHubApproach(e,j,x,y,z,reach) {
  let best = null, score = Infinity, cell = companionHubFloorTest(e.level)
  for (let dx=-3;dx<=3;dx++) for (let dz=-3;dz<=3;dz++) {
    if (dx*dx+dz*dz > (reach ? reach*reach : 10) || (!dx && !dz)) continue
    let a=x+dx,c=z+dz
    for (let h=0;h<3;h++) {
      let b = y+[0,-1,1][h]
      if (j.triedFeet && j.triedFeet[a+','+b+','+c]) continue
      let d = Math.hypot(a+0.5-e.x,c+0.5-e.z,b-e.y) + Math.abs(b-y) + Math.hypot(dx,dz)*1.1
      if (d >= score || !companionHubStandable(e.level,a,b,c,cell) || companionHubLavaNear(e.level,a,b,c)) continue
      score=d; best=[a,b,c]
    }
  }
  if (best) companionHubWalkTo(e,j,best)
  else { j.walking=false; j.routeTo=null }
}
function companionHubWalkTo(e,j,spot) {
  let task = new companionHubGoXZ(spot[0],spot[2])
  if (j.mode=='cavern') {
    if (!companionHubSoftWalk(e,task,'indoors')) return
  } else companionHubSoftWalk(e,task)
  e.controller.runUserTask(task)
  j.routeTo = [spot[0]+0.5,spot[1],spot[2]+0.5]
  j.routeDim = companionHubDim(e)
  j.routeTask = task
}

function companionHubBehindWall(e,t) {
  let dx=t[0]+0.5-e.x, dz=t[2]+0.5-e.z, d=Math.hypot(dx,dz)
  if (d>4.5 || d<1) return false
  let y=Math.floor(e.y+0.5)
  for (let k=0.25;k<d;k+=0.25) {
    let x=Math.floor(e.x+dx*k/d),z=Math.floor(e.z+dz*k/d)
    if ((x==Math.floor(e.x) && z==Math.floor(e.z)) || (x==t[0] && z==t[2])) continue
    let b=e.level.getBlock(x,y,z)
    if (companionHubTry(() => String(b.properties.get('open')))=='true') continue
    if (companionHubRoadblock(String(b.id)) || (companionHubFree(e.level,x,y,z)=='solid' && companionHubFree(e.level,x,y+1,z)=='solid')) return true
  }
  return false
}
function companionHubRouteGoal(server,e,n,task) {
  let mine = j => j.name.toLowerCase() == n
  // v0.164.0: company in the skull cavern follows too, but is not on the hub's follow list (12-27 15:21 held up at magma)
  let cave = companionHubStairs.find(j => j.mode=='cavern' && mine(j))
  if (cave && !cave.hit && task && companionHubFollowCls && task instanceof companionHubFollowCls) {
    let p = companionHubTry(() => server.getPlayerList().getPlayerByName(String(cave.follow))) || companionHubOwner(server)
    if (!p || companionHubDim(p) != companionHubDim(e) || companionHubDist(e,p) <= 4) return null
    return [p.x,p.y,p.z]
  }
  let sets = [companionHubChops,companionHubFishers,companionHubFarms,companionHubStores,companionHubMachineJobs,companionHubBuckets,companionHubSmelts]
  for (let i=0;i<sets.length;i++) {
    let j = sets[i].find(mine)
    if (!j) continue
    if (!j.walking || j.there || !j.routeTo || j.routeDim != companionHubDim(e) || (task && j.routeTask !== task && !companionHubTry(() => task.equals(j.routeTask)))) return null
    return j.routeTo
  }
  let come = companionHubComes.find(mine)
  if (!come && (companionHubHandsBusy(n) || companionHubBaseGuardHand(n))) return null
  let target = (companionHubCfg.swimTo || {})[n]
  if (!come && target && target.length == 3 && task) {
    let owner = companionHubOwner(server)
    if (owner && companionHubDim(owner) != companionHubDim(e)) return null
    return [Number(target[0]),target[1] == null ? null : Number(target[1]),Number(target[2])]
  }
  if (come || (companionHubCfg.following || []).indexOf(n) >= 0) {
    if (!come && (!task || (companionHubFollowCls && !(task instanceof companionHubFollowCls)))) return null
    let who = come ? come.to : (companionHubCfg.followTo || {})[n]
    let p = who ? (companionHubTry(() => server.getPlayerList().getPlayerByName(who)) || companionHubByName(server,who)) : companionHubOwner(server)
    if (!p || companionHubDim(p) != companionHubDim(e) || companionHubDist(e,p) <= (come ? come.dist : Math.max(3,Number(companionHubCfg.followDistance || 0)))) return null
    return [p.x,p.y,p.z]
  }
  // Other active mod walks (e.g. fetching materials) only while actually following a path.
  if (task && companionHubBusy(e)) return companionHubTry(() => {
    let path = e.controller.getBaritone().getPathingBehavior()
    if (!path.isPathing()) return null
    let dest = path.getCurrent().getPath().getDest()
    return [dest.getX()+0.5,dest.getY(),dest.getZ()+0.5]
  })
  return null
}
let companionHubRoutes = {}, companionHubRouteAt = -1
// Following and gathering can replace the underlying task on every replan.
// Count returns to the same start and destination even across those replacements.
let companionHubDetours = {}
function companionHubDetourAt(key,dim,x,y,z,t,tick) {
  let id=[dim,x,y,z,Math.floor(t[0]),t[1]==null?'':Math.floor(t[1]),Math.floor(t[2])].join(',')
  let recent=(companionHubDetours[key] || []).filter(a=>tick-a.at<600)
  let a=recent.find(v=>v.id==id)
  if (!a) {
    a={id:id,at:tick,attempts:0,avoid:{}}
    recent.push(a)
  }
  companionHubDetours[key]=recent.slice(-6)
  return a
}
function companionHubRouteStep(e,r) {
  if (r.lift && r.lift.left>0) {
    if (!companionHubClimbLift(e,r)) r.path=[]
    else companionHubRouteVelocity(e,0,0,0)
    return
  }
  if (r.magma) companionHubCrouch(e,true)
  let p = r.path[0], dx = p[0]+0.5-e.x, dz = p[2]+0.5-e.z, d = Math.hypot(dx,dz)
  if (d < 0.14 && Math.abs(p[1]-e.y) < 0.6) {
    r.path.shift(); r.stepAt = companionHubTicks
    return
  }
  if (r.viaGate && d<=1.6 && companionHubTicks-r.stepAt<=12 && e.level.hasChunk(p[0]>>4,p[2]>>4)) {
    let b=e.level.getBlock(p[0],p[1],p[2])
    if (companionHubPassage(b) && (companionHubGateProps(b)||{}).open=='false') return
  }
  // Revalidate the next cell even after planning. Let Minecraft resolve the swept body collision.
  let fall = r.drop && p[1] < e.y ? r.drop : 0
  if (d > 1.8 || Math.abs(p[1]-e.y)>2.25+fall || companionHubTicks-r.stepAt>22+fall*3 ||
      !companionHubStandable(e.level,p[0],p[1],p[2],r.magma ? companionHubMagmaCell(e.level,companionHubFloorTest(e.level)) : null) || companionHubLavaNear(e.level,p[0],p[1],p[2])) {
    r.path=[]; return
  }
  let f = Math.min(1,0.21/Math.max(0.001,d))
  let vy = Number(companionHubTry(() => e.getDeltaMovement().y()) || companionHubTry(() => e.getDeltaMovement().y) || 0)
  if (p[1]-e.y > 0.6 && companionHubTry(() => e.onGround())) vy=0.42
  if (p[1] < e.y-0.5 && vy>0) vy=0
  if (companionHubMineMover && companionHubMineVec && companionHubTry(() => {
    e.move(companionHubMineMover,new companionHubMineVec(dx*f,0,dz*f))
    companionHubRouteVelocity(e,0,vy,0)
    return true
  })) return
  companionHubRouteVelocity(e,dx*f,vy,dz*f)
}
function companionHubRouteVelocity(e,x,y,z) {
  if (companionHubMineVec && companionHubTry(()=>{ e.setDeltaMovement(new companionHubMineVec(x,y,z)); return true })) return
  e.setDeltaMovement(x,y,z)
}
// v0.165.0: places where a walk was held up and a way round was found, kept in the world's save. The next companion held
// up there goes round at once instead of pushing for 2.5 s first. Forgotten when the block changes or after two weeks.
let companionHubBlocked=[], companionHubBlockedServer=null
function companionHubBlockedLoad(server) {
  if (companionHubBlockedServer===server) return
  companionHubBlockedServer=server; companionHubBlocked=[]
  let saved=companionHubTry(() => String(server.persistentData.getString('companionHubBlocked')))
  let rows=saved && companionHubTry(() => JSON.parse(saved))
  if (!Array.isArray(rows)) return
  companionHubBlocked=rows.filter(s => s && typeof s.dim=='string' && typeof s.id=='string' && Array.isArray(s.at) && Array.isArray(s.by) &&
    s.at.length==3 && s.by.length==3 && s.at.concat(s.by).every(n => typeof n=='number' && isFinite(n)) && Date.now()-s.t<1209600000).slice(-120)
}
function companionHubBlockedSave(server) {
  companionHubTry(() => server.persistentData.putString('companionHubBlocked',JSON.stringify(companionHubBlocked)))
}
function companionHubBlockedNote(server,dim,at,by,id) {
  companionHubBlockedLoad(server)
  let old=companionHubBlocked.find(s => s.dim==dim && s.by.join()==by.join() && s.at.join()==at.join())
  if (old) {
    if (old.id==id && Date.now()-old.t<86400000) return
    old.id=id; old.t=Date.now()
  } else {
    companionHubBlocked.push({dim:dim,at:at,by:by,id:id,t:Date.now()})
    if (companionHubBlocked.length>120) companionHubBlocked.shift()
  }
  companionHubBlockedSave(server)
}
function companionHubBlockedHere(server,e,dim,x,y,z,t) {
  companionHubBlockedLoad(server)
  let s=companionHubBlocked.find(s => s.dim==dim && s.at[1]==y && Math.abs(s.at[0]-x)<=1 && Math.abs(s.at[2]-z)<=1 &&
    (s.by[0]+0.5-e.x)*(t[0]-e.x)+(s.by[2]+0.5-e.z)*(t[2]-e.z)>0)
  if (!s) return false
  if (String(e.level.getBlock(s.by[0],s.by[1],s.by[2]).id)==s.id) return true
  companionHubBlocked=companionHubBlocked.filter(v => v!==s)
  companionHubBlockedSave(server)
  return false
}
// v0.166.0 (12-27 12:23 Alex -> Noor's ticket booth): is the goal inside a building with no way in?
function companionHubSealed(e,t) {
  if (t[1]==null || Math.abs(e.y-t[1])>4 || Math.hypot(e.x-t[0],e.z-t[2])>16) return false
  let level=e.level, x=Math.floor(t[0]), y=Math.floor(t[1]), z=Math.floor(t[2])
  if (companionHubFree(level,x,y,z)!='free') y++
  if (companionHubFree(level,x,y,z)!='free' || companionHubFree(level,x,y+1,z)!='free') return false
  let cells=companionHubShutIn(level,x,y,z)
  if (!cells) return false
  let fx=Math.floor(e.x), fy=Math.floor(e.y+0.05), fz=Math.floor(e.z)
  for (let h=-1;h<=1;h++) if (cells[fx+','+(fy+h)+','+fz]) return false
  // a cave pocket is no building: something built has to stand round it
  return companionHubAxes.some(a => {
    for (let k=1;k<=8;k++) {
      let b=level.getBlock(x+a[0]*k,y+1,z+a[1]*k)
      if (companionHubFree(level,x+a[0]*k,y+1,z+a[1]*k)=='free') continue
      return companionHubBuiltIs(level,x+a[0]*k,y+1,z+a[1]*k,companionHubShort(String(b.id)))
    }
    return false
  })
}
function companionHubClimbPlan(server,e,dim,x,y,z,t) {
  let level=e.level, cell=companionHubFloorTest(level), max=companionHubCfg.softLanding===false ? 2 : 8
  let sky=(a,b,c) => companionHubTry(() => Boolean(level.getBlock(a,b,c).canSeeSky))===true
  if (!companionHubStandable(level,x,y,z,cell) || !sky(x,y+1,z)) return null
  let dx=t[0]-e.x, dz=t[2]-e.z
  let ways=companionHubAxes.filter(a => a[0]*dx+a[1]*dz>0.5).sort((a,b) => (b[0]*dx+b[1]*dz)-(a[0]*dx+a[1]*dz))
  for (let i=0;i<ways.length;i++) {
    let a=ways[i], h=0
    while (h<=max && cell(x+a[0],y+h,z+a[1])==2) h++
    if (h<2 || h>max) continue
    let clear=true
    // the cells the blocks go into must be plain air: nothing that grows or stands there is replaced
    for (let k=0;k<=h+1;k++) if (cell(x,y+k,z)!=1 || (k<h && String(level.getBlock(x,y+k,z).id)!='minecraft:air')) clear=false
    if (!clear || !sky(x,y+h,z)) continue
    let path=[], top=null
    for (let k=1;k<=4;k++) {
      let nx=x+a[0]*k, nz=z+a[1]*k
      if (companionHubLavaNear(level,nx,y,nz)) break
      if (cell(nx,y+h-1,nz)==2 && cell(nx,y+h,nz)==1 && cell(nx,y+h+1,nz)==1 && sky(nx,y+h,nz)) {
        if (k==4) break
        top=[nx,y+h,nz]; path.push(top); continue
      }
      if (!top) break
      let floor=companionHubNextFloor(level,top,nx,nz,cell,h+1)
      if (floor===null || floor>y+1 || !sky(nx,floor,nz) || companionHubShutIn(level,nx,floor,nz)!==null) break
      if (/farmland$/.test(String(level.getBlock(nx,floor-1,nz).id))) break
      path.push([nx,floor,nz])
      return {path:path,h:h}
    }
  }
  return null
}
function companionHubClimbHas(server,e,n) {
  if (companionHubCreative(server)) return true
  let c=companionHubCounts(e), have=0
  companionHubFillers.forEach(f => { have+=Number(c[f] || 0) })
  return have>=n
}
function companionHubClimbStart(server,e,r,plan,x,y,z) {
  if (!companionHubClimbHas(server,e,plan.h-1)) return false
  companionHubScafLoad(server)
  if (companionHubScafList.length+plan.h>250) return false
  r.temp=[]
  r.lift={x:x,y:y,z:z,left:plan.h-1,next:companionHubTicks,server:server}
  if (!companionHubClimbLift(e,r)) { companionHubClimbDone(r); return false }
  r.path=plan.path; r.drop=plan.h+1
  return true
}
// One block under the feet every 6 ticks. Each goes on the scaffold list of the world's save at once: if the game is closed
// or the climb is cut short, that list takes it away later (it knows a block a player put there from its own).
function companionHubClimbLift(e,r) {
  let l=r.lift, level=e.level
  if (companionHubTicks<l.next) return true
  if (companionHubFree(level,l.x,l.y+2,l.z)!='free' || String(level.getBlock(l.x,l.y,l.z).id)!='minecraft:air') return false
  let id=companionHubFiller(e), free=!id
  if (free && !companionHubCreative(l.server)) return false
  if (free) id='dirt'
  else if (!companionHubTake(e,id,1).length) return false
  e.setPosition(l.x+0.5,l.y+1,l.z+0.5)
  companionHubTry(() => level.getBlock(l.x,l.y,l.z).set('minecraft:'+id))
  if (String(level.getBlock(l.x,l.y,l.z).id)!='minecraft:'+id) {
    if (!free) companionHubPut(e,[Item.of('minecraft:'+id,1)])
    return false
  }
  let s={dim:companionHubDim(e),x:l.x,y:l.y,z:l.z,id:id,name:companionHubName(e),owner:companionHubUuid(e),at:Date.now(),free:free}
  r.temp.push({s:s,level:level})
  if (companionHubScafBlock.test(id)) { companionHubScafList.push(s); companionHubScafSave(l.server) }
  l.y++; l.left--; l.next=companionHubTicks+6
  r.stepAt=companionHubTicks+6
  return true
}
function companionHubClimbDone(r) {
  let list=r && r.temp
  if (!list) return
  let server=r.lift.server
  r.temp=null; r.lift=null
  for (let i=list.length-1;i>=0;i--) {
    let s=list[i].s, level=list[i].level
    // not loaded or not gone: stays on the scaffold list for later
    if (companionHubTry(() => level.hasChunk(s.x>>4,s.z>>4))===false) continue
    if (String(level.getBlock(s.x,s.y,s.z).id)=='minecraft:'+s.id && !companionHubBuilt(s.dim,s.x,s.y,s.z)) {
      companionHubTry(() => level.getBlock(s.x,s.y,s.z).set('minecraft:air'))
      if (String(level.getBlock(s.x,s.y,s.z).id)!='minecraft:air') continue
      companionHubForgetScaffold(s)
      if (!s.free) companionHubPut(r.e,[Item.of('minecraft:'+s.id,1)])
    }
    companionHubScafList=companionHubScafList.filter(q => !(q.dim==s.dim && q.x==s.x && q.y==s.y && q.z==s.z))
  }
  companionHubScafSave(server)
}
function companionHubMagmaDone(r) {
  companionHubClimbDone(r)
  if (r && r.magma) { r.magma=false; companionHubCrouch(r.e,false) }
}
// Every way a walk can end goes through here, so nobody is left sneaking.
function companionHubRouteDrop(key) {
  companionHubMagmaDone(companionHubRoutes[key])
  delete companionHubRoutes[key]
}
// How far down it may hop when it is stuck up on a tree or a pillar and wants to go lower (12-27 15:27 Sunny, 11 up). 0 = not such a place.
function companionHubHopDepth(e,x,y,z,t) {
  if (companionHubCfg.softLanding === false) return 0
  let under=String(e.level.getBlock(x,y-1,z).id)
  if (!/(_leaves|_log|_wood)$/.test(under) && companionHubDrops(e.level,x,y,z) < 3) return 0
  let depth = t[1]==null ? 12 : Math.floor(y-t[1])+1
  return depth < 3 ? 0 : Math.min(16,depth)
}
function companionHubNavigate(server,e) {
  let n=companionHubName(e).toLowerCase(), key=companionHubUuid(e) || n, r=companionHubRoutes[key], tick=companionHubTicks
  if (companionHubCfg.pathGuard === false || Number((companionHubCfg.climb || {})[n])>Date.now() || companionHubPerchWait[key] || companionHubMatchBusy(n) ||
      companionHubTry(() => e.isPassenger()) || companionHubWet(e) || companionHubTry(() => e.isSleeping())) {
    companionHubRouteDrop(key); return
  }
  let task=companionHubTry(() => e.controller.getUserTaskChain().getCurrentTask())
  // The task can start before the next config update delivers its destination.
  let pureWalk=task && ((companionHubGoXZ && task instanceof companionHubGoXZ) || (companionHubFollowCls && task instanceof companionHubFollowCls))
  if (pureWalk && !companionHubSoftWalks[key] && !companionHubBuildBusy(n) && !companionHubStairsBusy(n)) companionHubSoftWalk(e,task)
  let walk=companionHubSoftWalks[key]
  let t=companionHubRouteGoal(server,e,n,task)
  if (!t || !isFinite(t[0]) || !isFinite(t[2]) || Math.hypot(e.x-t[0],e.z-t[2])<0.8) { companionHubRouteDrop(key); return }
  let dim=companionHubDim(e)
  let target=(companionHubCfg.swimTo || {})[n]
  let tracked=target && t[0]===Number(target[0]) && t[2]===Number(target[2]) && t[1]==target[1]
  let distance=Math.hypot(e.x-t[0],e.z-t[2],t[1]==null?0:e.y-t[1])
  if (!r || r.dim!=dim || r.e!==e || tick-r.last>12 ||
      (tracked && (r.t[0]!=t[0] || r.t[1]!=t[1] || r.t[2]!=t[2])) ||
      (Math.hypot(t[0]-r.t[0],t[2]-r.t[2])>3 && r.path.length) ||
      (r.task!==task && !companionHubTry(() => task.equals(r.task)))) {
    companionHubMagmaDone(r)
    r=companionHubRoutes[key]={e:e,task:task,dim:dim,x:e.x,y:e.y,z:e.z,t:t,since:tick,path:[],tries:0,best:distance,attempts:0,avoid:{}}
  }
  r.last=tick
  if (tracked && distance<r.best-0.8) {
    r.best=distance; r.attempts=0; r.avoid={}; r.first=null; r.blocked=false
  }
  if (r.path.length) {
    companionHubRouteStep(e,r)
    if (!r.path.length) { r.since=tick; r.x=e.x; r.y=e.y; r.z=e.z; companionHubMagmaDone(r) }
    return
  }
  let x=Math.floor(e.x), y=Math.floor(e.y+0.5), z=Math.floor(e.z)
  let here=String(e.level.getBlock(x,y,z).id), under=String(e.level.getBlock(x,y-1,z).id)
  let perched=companionHubFixture(here) || companionHubFixture(under)
  let pure = pureWalk || (companionHubCfg.swimTo || {})[n] || (companionHubCfg.following || []).indexOf(n)>=0 || companionHubComes.some(j => j.name.toLowerCase()==n)
  if (task && companionHubCfg.softWalk !== false && (pure || (walk && !walk.boundary))) {
    let indoor = perched || companionHubProtected(dim,x,y,z) || companionHubAxes.some(a => {
      let id=String(e.level.getBlock(x+a[0],y,z+a[1]).id)
      return companionHubFixture(id) || companionHubPathAvoidRe.test(id)
    })
    if (indoor || !walk || walk.boundary) companionHubSoftWalk(e,task,indoor ? 'indoors' : false)
  }
  if (Math.hypot(e.x-r.x,e.z-r.z)>1.25 || (perched && Math.abs(e.y-r.y)>1.4)) {
    r.x=e.x;r.y=e.y;r.z=e.z;r.since=tick;r.tries=0
    return
  }
  if (companionHubRouteAt == tick || tick-r.since < 8) return
  let known=!perched && !r.tries && companionHubBlockedHere(server,e,dim,x,y,z,t)
  if (tick-r.since < (known ? 8 : perched ? 24 : 50)+Math.min(150,r.tries*30)) return
  if (tracked && r.attempts>=3) {
    // Suppress repeated identical searches, but let a changed world or new task recover.
    if (!r.blocked) { r.blocked=true; r.blockedAt=tick }
    if (tick-r.blockedAt<600) return
    r.blocked=false; r.attempts=0; r.avoid={}; r.first=null
  }
  let attempt=tracked?r:companionHubDetourAt(key,dim,x,y,z,t,tick)
  if (attempt.attempts>=3) return
  let dx=t[0]-e.x,dz=t[2]-e.z,fx=x+(Math.abs(dx)>=Math.abs(dz)?Math.sign(dx):0),fz=z+(Math.abs(dz)>Math.abs(dx)?Math.sign(dz):0)
  let id=perched ? (companionHubFixture(here)?here:under) : String(e.level.getBlock(fx,y,fz).id)
  let fy=y
  if (!perched && /:air$/.test(id)) { id=String(e.level.getBlock(fx,y+1,fz).id); fy=y+1 }
  if (tracked && r.sealed) { r.since=tick; return }
  companionHubRouteAt=tick
  r.t=t;r.since=tick;r.stepAt=tick;r.tries++
  if (attempt.first) attempt.avoid[attempt.first]=true
  if (!tracked) attempt.at=tick
  attempt.attempts++
  r.viaGate=attempt.attempts>1
  r.path=companionHubRoute(e.level,[x,y,z],t,perched,r.viaGate?attempt:null)
  r.drop=0; r.magma=false
  if (tracked && !r.sealed) r.sealed=companionHubTry(() => companionHubSealed(e,t))===true
  let how=''
  if (!r.path.length) {
    let depth=companionHubHopDepth(e,x,y,z,t)
    if (depth) {
      r.path=companionHubRoute(e.level,[x,y,z],t,perched,null,{drop:depth})
      if (r.path.length) { r.drop=depth; how='drop' }
    }
  }
  if (!r.path.length && companionHubTry(() => Number(e.health)) > 6) {
    r.path=companionHubRoute(e.level,[x,y,z],t,perched,null,{magma:true})
    if (r.path.length) { r.magma=true; how='magma' }
  }
  if (r.sealed) r.path=[]
  else if (attempt.attempts>=(r.path.length ? 3 : 2) && !how && !perched) {
    let over=companionHubTry(() => companionHubClimbPlan(server,e,dim,x,y,z,t))
    if (over && companionHubClimbStart(server,e,r,over,x,y,z)) how='climb'
  }
  attempt.first=r.path.length ? r.path[0].join(',') : null
  if (r.path.length && !how && !perched && !/:air$/.test(id) && Math.hypot(t[0]-fx-0.5,t[2]-fz-0.5)>1.5) companionHubBlockedNote(server,dim,[x,y,z],[fx,fy,fz],id)
  if (r.tries==1 || r.tries%4==0 || how || r.sealed) companionHubEvent({kind:'detour',name:companionHubName(e),block:id,from:[x,y,z],target:t,steps:r.path.length,under:under,how:how,known:known,sealed:r.sealed===true})
}
companionHubOnTick('local detour', event => {
  if (companionHubTicks%5==1) {
    if (companionHubTicks%600==1) Object.keys(companionHubDetours).forEach(k=>{
      if (!companionHubDetours[k].some(a=>companionHubTicks-a.at<600)) delete companionHubDetours[k]
    })
    Object.keys(companionHubRoutes).forEach(k => { if (companionHubTicks-companionHubRoutes[k].last>12) companionHubRouteDrop(k) })
    companionHubNearby(event.server).forEach(e => companionHubNavigate(event.server,e))
  } else {
    Object.keys(companionHubRoutes).forEach(k => {
      let r=companionHubRoutes[k]
      if (r.path.length && companionHubTry(() => r.e.isAlive())) companionHubNavigate(event.server,r.e)
    })
  }
})`;
