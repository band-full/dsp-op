import { check, draft, setOutputs, validate } from './project.mjs'
import { driverFor } from './drivers.mjs'
import { resetMixer } from './routing.mjs'

export function compareSettings(mod,state,base={}) {
  return driverFor(mod.profile).settings.fieldsFor(mod,state).map(row=>{
    const {key,local,remote,available,blocked}=row,old=base[key]
    const kind=!available?'unavailable':local===remote?'equal':local===undefined?'unset':old===undefined?'different':
      local===old?'device':remote===old?'project':'conflict'
    const canRead=available && kind!=='equal'
    return {...row,kind,old,canRead,canWrite:canRead && !blocked}
  })
}

// Store only canonical values confirmed equal on this module and serial.
// Project snapshots and the undo stack never own a device session.
export function comparisons(mod,state) {
  const key=state.serial && 'dsp-op:sync:'+mod.profile+':'+mod.id+':'+state.serial
  let base={}
  if (key) try { base=JSON.parse(localStorage.getItem(key))??{} } catch { /* session only */ }
  function read(mod,state) {
    const rows=compareSettings(mod,state,base)
    const touched=rows.filter(r=>r.kind==='equal' && r.old!==r.remote)
    if (touched.length) {
      base={...base,...Object.fromEntries(touched.map(r=>[r.key,r.remote]))}
      if (key) try { localStorage.setItem(key,JSON.stringify(base)) } catch { /* session only */ }
    }
    return rows
  }
  return read
}

function importValue(p,i,state,row) {
  const mod=p.modules[i],{settings}=driverFor(mod.profile)
  const patch=settings.projectPatch(mod.system,state,row.key,row.remote)
  if (patch.channels) setOutputs(p,i,patch.native,patch.channels)
  else Object.assign(mod.system,patch)
}

export function syncPlan(p,i,state,choices) {
  const next=draft(p),mod=next.modules[i],{settings}=driverFor(mod.profile)
  const writes=[],imports=[]
  for (const row of compareSettings(mod,state)) {
    const direction=choices[row.key]
    if (direction==='read') {
      check(row.canRead,'Refresh the device and review the selection.')
      imports.push(row.key)
      importValue(next,i,state,row)
    } else if (direction==='write') {
      check(row.canWrite,row.blocked || 'Refresh the device and review the selection.')
      writes.push(row)
    }
  }
  const plan=settings.plan(imports,writes)
  if (imports.length) {
    resetMixer(next,i,plan.warnings)
    validate(next,false)
  }
  return {next,imports,writeCount:writes.length,...plan}
}

export function newFromDevice(p,i,state) {
  const m=p.modules[i],{hid}=driverFor(m.profile)
  m.system.serial=state.serial
  if (hid.controlReason(state)) return
  for (const row of compareSettings(m,state)) {
    if (row.available) importValue(p,i,state,row)
  }
}

export function livePatch(before,after,state) {
  const {liveKeys,projectValues,deviceValues}=driverFor(before.profile).settings
  const a=projectValues(before.system),b=projectValues(after.system),d=deviceValues(state)
  const patch={}
  for (const k of liveKeys) {
    if (a[k]===b[k] || b[k]===undefined || b[k]===d[k]) continue
    check(a[k]===d[k],'Device settings differ. Review Compare & Sync before editing live.')
    patch[k]=b[k]
  }
  return patch
}
