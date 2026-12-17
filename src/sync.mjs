import { check, draft, setOutputs, validate } from './project.mjs'
import { driverFor } from './drivers.mjs'
import { resetMixer } from './routing.mjs'

export function compareSettings(mod,state,base={},project,i=project?.modules.indexOf(mod)) {
  return driverFor(mod.profile).settings.fieldsFor(mod,state,project,i).map(row=>{
    const {key,local,remote,available,blocked}=row,old=base[key]
    const kind=!available?'unavailable':local===remote?'equal':local===undefined?'unset':old===undefined?'different':
      local===old?'device':remote===old?'project':'conflict'
    const changed=available && kind!=='equal'
    return {...row,kind,old,canRead:changed && !row.writeOnly,canWrite:changed && local!==undefined && !blocked}
  })
}

// Store only canonical values confirmed equal on this module and serial.
// Project snapshots and the undo stack never own a device session.
export function comparisons(mod,state) {
  const key=state.serial && 'dsp-op:sync:'+mod.profile+':'+mod.id+':'+state.serial
  let base={}
  if (key) try { base=JSON.parse(localStorage.getItem(key))??{} } catch { /* session only */ }
  function read(mod,state,project,record=true) {
    const rows=compareSettings(mod,state,base,project)
    if (!record) return rows
    const touched=rows.filter(r=>r.kind==='equal' && r.old!==r.remote)
    if (touched.length) {
      base={...base,...Object.fromEntries(touched.map(r=>[r.key,r.remote]))}
      if (key) try { localStorage.setItem(key,JSON.stringify(base)) } catch { /* session only */ }
    }
    return rows
  }
  return read
}

function importValue(p,i,state,row,warnings) {
  const mod=p.modules[i],{settings}=driverFor(mod.profile)
  if (row.bank || row.control) return settings.importPreset(p,i,state,row,warnings)
  const patch=settings.projectPatch(mod.system,state,row.key,row.remote)
  if (patch.channels) setOutputs(p,i,patch.native,patch.channels)
  else Object.assign(mod.system,patch)
}

export function syncPlan(p,i,state,choices) {
  const next=draft(p),mod=next.modules[i],{settings}=driverFor(mod.profile)
  const writes=[],imports=[],warnings=[]
  for (const row of compareSettings(mod,state,{},next,i)) {
    const direction=choices[row.key]
    if (direction==='read') {
      check(row.canRead,'Refresh the device and review the selection.')
      imports.push(row.key)
      importValue(next,i,state,row,warnings)
    } else if (direction==='write') {
      check(row.canWrite,row.blocked || 'Refresh the device and review the selection.')
      writes.push(row)
    }
  }
  const plan=settings.plan(imports,writes,state)
  plan.warnings.push(...warnings)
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
  for (const row of compareSettings(m,state,{},p,i)) {
    if (row.canRead) importValue(p,i,state,row,[])
  }
  resetMixer(p,i)
}

// Fast paths only send project edits against a previously matched device value.
// Live also limits the selection to fields edited since the gesture began.
export function pendingRows(rows,liveKeys) {
  const ready=r=>r.kind==='project' && r.canWrite && !r.review && (!liveKeys || r.live && liveKeys.has(r.key))
  return rows.filter(r=>ready(r) && (!r.requires || rows.every(other=>
    !r.requires.includes(other.key) || other.kind==='equal' || ready(other))))
}

export function changedKeys(before,after) {
  const values=new Map(before.map(r=>[r.key,r.local]))
  return after.filter(r=>r.live && values.has(r.key) && values.get(r.key)!==r.local).map(r=>r.key)
}

export async function transferSelection(link,project,i,base,choices,sent) {
  const mod=project.modules[i],{settings}=driverFor(mod.profile)
  const plan=syncPlan(project,i,base,choices)
  const selected=new Set([...plan.imports,...Object.keys(choices).filter(k=>choices[k]==='write')])
  const fields=state=>new Map(compareSettings(mod,state,{},project,i).map(r=>[r.key,r]))
  const previous=fields(base)
  function verify(keys) {
    const current=fields(link.state)
    for (const key of keys) {
      const row=current.get(key),old=previous.get(key)
      check(row && old && row.remote===old.remote,(old?.label??key)+' changed on the device. Read again and review.')
    }
  }
  const groups=[plan.power,plan.hardware,plan.banks].filter(group=>Object.keys(group).length)
  if (plan.imports.length || groups.length>1) {
    check(await link.refresh(true),'Device busy. Read again.')
    if (Object.keys(plan.power).length)
      check(base.status.preset===link.state.status.preset,'Device preset changed. Review the current settings.')
    verify([...settings.guardKeys,...selected])
  }
  // Each writer also re-reads the affected block under the session lock.
  if (plan.writeCount) await settings.write(link,plan,base,mod.system.serial,sent)
  if (plan.imports.length) verify(plan.imports)
  return plan
}
