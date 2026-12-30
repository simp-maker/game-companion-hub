// Shared with the Rhino relay. Recompute from the actual pockets before spending anything.
export function companionHubWoodPlan(inv, item, amount) {
  let slab = /^(oak|birch)_slab$/.exec(item)
  if (item==='smoker' && amount>0 && amount<=8 && Math.floor(amount)===amount) {
    if (Number(inv.furnace || inv['minecraft:furnace'] || 0)<amount) return null
    let take={furnace:amount}, left=4*amount
    Object.keys(inv).forEach(k=>{
      let id=k.replace(/^minecraft:/,'')
      if (!/^(stripped_)?(oak|birch|dark_oak|spruce|acacia|jungle|mangrove|cherry)_(log|wood)$/.test(id)) return
      let n=Math.min(left,Number(inv[k]) || 0)
      if (n>0) { take[id]=n; left-=n }
    })
    return left ? null : {take:take,n:amount,logs:4*amount,planks:0,spare:0}
  }
  if (!slab && item !== 'crafting_table') return null
  if (!(amount > 0 && amount <= (slab ? 60 : 8))) return null
  let batches = Math.ceil(amount / (slab ? 6 : 1))
  let need = batches * (slab ? 3 : 4), take = {}, spare = 0, plank = '', wood = {}
  Object.keys(inv).forEach(k => {
    let id = k.replace(/^minecraft:/,'')
    let m = /^(stripped_)?(oak|birch|dark_oak|spruce|acacia|jungle|mangrove|cherry)_(planks|wood|log)$/.exec(id)
    if (!m || (slab && m[2] !== slab[1]) || (m[1] && m[3] === 'planks')) return
    wood[id] = Number(inv[k]) || 0
  })
  let planks = 0, logs = 0
  for (let pass = 0; pass < 2; pass++) {
    Object.keys(wood).forEach(id => {
      let log = !/_planks$/.test(id)
      if (need <= 0 || log !== (pass === 1) || wood[id] <= 0) return
      let n = Math.min(wood[id], Math.ceil(need / (log ? 4 : 1)))
      take[id] = n
      need -= n * (log ? 4 : 1)
      if (log) {
        logs += n
        plank = id.replace(/^stripped_/,'').replace(/_(log|wood)$/,'_planks')
        spare = Math.max(0,-need)
      } else planks += n
    })
  }
  return need > 0 ? null : {take:take,plank:plank,spare:spare,n:batches*(slab ? 6 : 1),planks:planks,logs:logs}
}
