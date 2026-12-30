// Shared by the KubeJS store hand, farm, mine return, memory and warehouse sort.
export const WAREHOUSE_RELAY = String.raw`
function companionHubAtBox(c,p) {
  return !!p && c.x==p[0] && c.y==p[1] && c.z==p[2]
}
function companionHubHomeBoxes(dim) {
  let homes=(companionHubCfg.chestHomes || {})[dim] || {}, boxes={}
  Object.keys(homes).forEach(id=>{
    let p=homes[id]
    boxes[[p[0],p[1],p[2]].join(',')]=String(p[3])
  })
  return boxes
}
function companionHubIsHome(boxes,c,mate,lab) {
  let key=lab?lab.key:''
  return boxes[[c.x,c.y,c.z].join(',')]===key || !!(mate && boxes[mate.join(',')]===key)
}
function companionHubWarehouse(level,j,groups) {
  let dim=String(level.dimension), cfg=companionHubCfg
  let homes=(!j.reclass && cfg.chestHomes && cfg.chestHomes[dim]) || {}
  let boxes=[], mine=[], signed=false, me=String(j.name||"").toLowerCase()
  // JsonIO returns Java lists. Their .some() can return a boxed false,
  // which Rhino's outer JS Array.some treats as a match for every chest.
  let own=companionHubArr(cfg.ownChests), free=companionHubArr(cfg.freeChests)
  j.storeReason=''
  groups.forEach(cells=>{
    // Another companion's own chest stays off-limits. The companion's own chest is its last choice
    // when it stores (12-22 21:38 and 12-23 03:36: Steve at his tower had only his own chests nearby).
    let owner=cells.map(c=>own.find(p=>companionHubAtBox(c,p))).find(p=>!!p)
    if (owner) {
      if (me && String(owner[3]).toLowerCase()==me && !cells.some(c=>companionHubOtherOwned(c,j.name,level))) mine.push({cells:cells,lab:null,key:"",mine:true})
      return
    }
    let labs=cells.map(c=>companionHubChestLab(level,c,j))
    if (labs.some(l=>l && l.keep)) return
    let lab=labs.find(l=>!!l)
    if (lab) signed=true
    if (!(lab && lab.misc) && cells.some(c=>free.some(p=>companionHubAtBox(c,p)))) return
    boxes.push({cells:cells,lab:lab,key:lab?lab.key:''})
  })
  return {boxes:boxes,mine:mine,homes:homes,active:!!j.reclass || (cfg.chestSigns!==false && (signed || cfg.packSkills || Object.keys(homes).length>0))}
}
// A full destination remains a valid sort target (other goods may move out).
// Memorized homes must still have the same sign, in the same dimension.
function companionHubWarehouseRoutes(room,j,st,sorting) {
  let id=companionHubShort(st.id), home=room.homes[id], routes=[], full=false, miscFull=false
  let stock=!j.reclass && companionHubCfg.preferStocked!==false
  room.boxes.forEach(b=>{
    let saved=home && home[3]==b.key && b.cells.some(c=>companionHubAtBox(c,home))
    let rank=companionHubLabelHit(b.lab,id,st)
    let misc=b.lab && b.lab.misc && !rank
    let held=!sorting && stock && !saved && !rank && !misc && companionHubStockCount(b.cells,st)>0
    if (!saved && !rank && !misc && !held) return
    if (!sorting && !b.cells.some(c=>companionHubChestRoom(c.be,st))) {
      if (misc) miscFull=true
      else full=true
      return
    }
    let n=stock && !misc?companionHubStockCount(b.cells,st):0
    let tier=saved?0:misc?3:!sorting && n?1:2
    routes.push({box:b,tier:tier,rank:rank,n:n})
  })
  let mineFull=false
  if (!sorting) (room.mine||[]).forEach(b=>{
    if (b.cells.some(c=>companionHubChestRoom(c.be,st))) routes.push({box:b,tier:4,rank:0,n:0})
    else mineFull=true
  })
  if (!sorting && !routes.length && !j.storeReason) {
    j.storeReason=miscFull ? (full?'분류 상자와 잡동사니 모두 넣을 공간이 없어요':'잡동사니에 넣을 공간이 없어요') :
      full?'분류 상자가 가득 찼고 잡동사니를 찾지 못했어요' :
      mineFull?(room.boxes.length?'맞는 공용 상자가 없고 내 상자도 가득 찼어요':'범위 안에 공용 상자가 없고 내 상자도 가득 찼어요'):
      room.boxes.length?'범위 안에 맞는 분류나 잡동사니 상자를 찾지 못했어요':'범위 안에 사용할 수 있는 공용 상자가 없어요'
  }
  return routes.sort((a,b)=>a.tier-b.tier || a.rank-b.rank || b.n-a.n || a.box.cells[0].d-b.box.cells[0].d)
}
function companionHubWarehousePut(routes,st,e,j) {
  let before=Number(st.count)
  for (let i=0;i<routes.length && !st.isEmpty();i++) {
    let cells=routes[i].box.cells
    if (e && !cells.some(c=>Math.hypot(e.x-c.x-0.5,e.y-c.y-0.5,e.z-c.z-0.5)<=10)) {
      if (!j.nextChest) j.nextChest=cells[0]
      break
    }
    companionHubChestFill([cells],st,true)
    if (!st.isEmpty()) companionHubChestFill([cells],st,false)
  }
  return before-Number(st.count)
}
function companionHubWarehouseScan(server,op) {
  let p=companionHubOwner(server)
  if (!p) return
  let level=p.level, dim=companionHubDim(p), j={reclass:true}
  let groups=companionHubChestGroups(level,companionHubChests(level,p.x,p.y,p.z,24))
  let room=companionHubWarehouse(level,j,groups)
  let seen={}, rows=[], conflicts=[], skipped=[]
  room.boxes.forEach(b=>{
    let items={}
    b.cells.forEach(c=>{
      for (let i=0;i<c.be.getContainerSize();i++) {
        let st=c.be.getItem(i)
        if (!st || st.isEmpty()) continue
        let id=companionHubShort(st.id)
        let r=items[id] || (items[id]={box:b,n:0,rank:companionHubLabelHit(b.lab,id,st)})
        r.n+=Number(st.count)
      }
    })
    Object.keys(items).forEach(id=>{(seen[id] || (seen[id]=[])).push(items[id])})
  })
  let manual=String(op.item || '')
  Object.keys(seen).forEach(id=>{
    if (manual && manual!=id) return
    let places=seen[id]
    let valid=places.filter(r=>!(r.box.lab && r.box.lab.misc) &&
      (manual?r.box.cells===groups[0] && r.box.cells[0].d<=4.5:r.rank>0))
    if (!valid.length) { skipped.push(id); return }
    valid.sort((a,b)=>a.rank-b.rank || b.n-a.n || a.box.cells[0].d-b.box.cells[0].d)
    let b=valid[0].box, c=b.cells[0]
    if (places.length>1) conflicts.push(id+' → '+b.key)
    rows.push([id,c.x,c.y,c.z,b.key])
  })
  companionHubEvent({kind:'warehouse',op:Number(op.id),dim:dim,rows:rows,conflicts:conflicts,skipped:skipped})
}
// Plan on copies so even a pair of full chests can exchange their contents.
// If the proposed layout cannot fit, keep unresolved stacks in their original
// slots and only transfer what can actually be accepted by another chest.
function companionHubWarehouseSort(room,j) {
  let pool=[], moved={}, total=0, pending=0, layout=[]
  room.boxes.forEach(b=>{
    b.planned=b.cells.map(c=>{
      let size=Number(c.be.getContainerSize()), slots=[]
      for (let i=0;i<size;i++) {
        slots.push(companionHubEmpty)
        let st=c.be.getItem(i)
        if (!st || st.isEmpty()) continue
        let routes=companionHubWarehouseRoutes(room,j,st,true)
        pool.push({box:b,be:c.be,slot:i,st:st.copy(),id:companionHubShort(st.id),routes:routes})
      }
      let limit=companionHubTry(()=>Number(c.be.getMaxStackSize())) || 64
      return {be:{getContainerSize:()=>size,getItem:i=>slots[i],setItem:(i,s)=>{slots[i]=s},
        getMaxStackSize:()=>limit,setChanged:()=>{}}}
    })
  })
  let note=(id,n)=>{if (n>0) {moved[id]=(moved[id]||0)+n;total+=n}}
  let priority=r=>!r.routes.length?0:r.routes[0].box==r.box?1:2
  pool.sort((a,b)=>priority(a)-priority(b) || (a.id<b.id?-1:a.id>b.id?1:0))
  let fits=pool.every(r=>{
    let routes=r.routes.length?r.routes:[{box:r.box}]
    if (!r.routes.length) pending+=Number(r.st.count)
    for (let i=0;i<routes.length && !r.st.isEmpty();i++) {
      let b=routes[i].box
      let n=companionHubWarehousePut([{box:{cells:b.planned}}],r.st)
      if (b!=r.box) note(r.id,n)
    }
    return r.st.isEmpty()
  })
  if (fits) {
    let writes=[]
    room.boxes.forEach(b=>b.cells.forEach((c,k)=>{
      for (let i=0;i<c.be.getContainerSize();i++) {
        let old=c.be.getItem(i), next=b.planned[k].be.getItem(i)
        if (old.isEmpty() && next.isEmpty()) continue
        if (!old.isEmpty() && !next.isEmpty() && old.count==next.count && companionHubSameItem(old,next)) continue
        writes.push({be:c.be,i:i,old:old.copy(),next:next})
      }
    }))
    let at=0
    try {
      for (;at<writes.length;at++) { let w=writes[at]; w.be.setItem(w.i,w.next) }
      room.boxes.forEach(b=>b.cells.forEach(c=>c.be.setChanged()))
    } catch (err) {
      for (let i=Math.min(at,writes.length-1);i>=0;i--) {
        let w=writes[i]
        companionHubTry(()=>{ w.be.setItem(w.i,w.old);w.be.setChanged() })
      }
      throw err
    }
  } else {
    moved={}; total=0; pending=0
    pool.forEach(r=>{
      let st=r.be.getItem(r.slot)
      if (!st || st.isEmpty()) return
      let part=st.copy(), before=Number(part.count)
      try {
        for (let i=0;i<r.routes.length && !part.isEmpty();i++) {
          if (r.routes[i].box==r.box) break
          companionHubWarehousePut([r.routes[i]],part)
        }
      } finally {
        let n=before-Number(part.count)
        if (n) { st.shrink(n);r.be.setChanged();note(r.id,n) }
        if (!r.routes.some(t=>t.box==r.box)) pending+=Number(part.count)
      }
    })
  }
  room.boxes.forEach(b=>{
    let c=b.cells[0], size=0, used=0
    b.cells.forEach(cell=>{
      size+=Number(cell.be.getContainerSize())
      used+=Number(cell.be.getContainerSize())-companionHubChestCounts(cell.be).free
    })
    layout.push([c.x,c.y,c.z,b.key || (used?'mixed':'empty'),used,size,0])
  })
  return {moved:moved,total:total,chests:room.boxes.length,layout:layout,pending:pending,made:0,lack:0,folded:[],wood:{}}
}
`
