import { controlReason, controlProblem, powerValues, hardwareProblem, outputPatch, muteChannels, deviceLimiter, toCdb, validVolume } from './fusion-hid.mjs'
import { limiter, validLimiter } from './fusion.mjs'
import fusion from '../profiles/fusion.mjs'

const {hardwareKeys:hardware,powerKeys}=fusion
export const liveKeys=powerKeys.filter(key=>key!=='softclip')
export const guardKeys=['outputs']
const banks=fusion.outputs.map(n=>'limiter'+n)
const channelNumbers=s=>fusion.layouts[s.native][s.channels]
const importsOnly=['native','amp','bridged',...banks]
const fields=[...hardware,...powerKeys,...importsOnly]

// A bank is imported as a unit. Compare its actual words, not rounded UI values.
// The compact key also works with the per-field baseline and fresh-read checks.
function limiterValues(model) {
  const {amp,bridged,limiters}=model
  const values={amp:amp && fusion.limiter.amps[amp]?amp:undefined,bridged}
  if (validLimiter(model)) limiters.forEach((l,i)=>{
    values[banks[i]]=JSON.stringify(limiter.comparison(l))
  })
  return values
}

// A pair of active outputs on an xx1 uses CH1 and CH3. CH2 is never
// inferred from the number of outputs reported by the controller.
export function projectValues(s) {
  const {oem,stereo,fanEnabled,standby,standbyMode,detect,wakeOnLine,softclip}=s
  const outputs=channelNumbers(s).join('')
  return {outputs,native:s.native,oem,stereo,fanEnabled,standby,standbyMode,detect,wakeOnLine,softclip,...limiterValues(s),
    startupCdb:s.last?null:toCdb(s.startup)}
}

// With CH3 active, xx2 and xx3 can have the same physical banks.
// An OEM code alone does not identify the original family.
function deviceFamily(outputs,config) {
  if (outputs==='13') return 1
  if (outputs!=='123') return outputs.length
  if (!config.oem) return fusion.dualOutputModels.includes(config.moduleCode)?2:3
}

export function deviceValues(state) {
  const {config:c,identity:id}=state
  const outputs=muteChannels(id).join('')
  const native=deviceFamily(outputs,c)
  return {outputs,native,oem:c.oem,stereo:c.stereo??undefined,
    fanEnabled:c.fanEnabled,...powerValues(state.status),...limiterValues(deviceLimiter(state))}
}

function hardwarePatch(state,key,v) {
  if (key==='outputs') return outputPatch(state,v)
  if (key==='oem') return v?{moduleCode:fusion.oemCode}:undefined
  return {[key]:v}
}

export function fieldsFor(mod,state) {
  const local=projectValues(mod.system),remote=deviceValues(state)
  const reason=controlReason(state,mod.system.serial)
  // A layout import already sets the family. Offer a separate correction
  // only when the physical channels already agree.
  return fields.filter(k=>k!=='native' || local.outputs===remote.outputs && remote.native!==undefined).map(key=>{
    const a=local[key],b=remote[key]
    const group=importsOnly.includes(key)?'profile':hardware.includes(key)?'hardware':'power'
    const available=!reason && b!==undefined && (key!=='standbyMode' || fusion.standbyModes[b]!==undefined) &&
      (key!=='standby' || b>0) && (key!=='startupCdb' || b===null || validVolume(b))
    const row={key,group,local:a,remote:b,available,bulkWrite:group==='power'}
    if (!available) return {...row,blocked:reason || 'Unknown device value'}
    if (a===b) return row
    if (group==='profile') row.blocked='Import to the project only'
    else if (a===undefined) row.blocked='Set a project value first'
    else if (group==='power') {
      row.patch={[key]:a}
      row.blocked=controlProblem(state,state.status,row.patch)
    } else {
      row.patch=hardwarePatch(state,key,a)
      row.blocked=row.patch?hardwareProblem(state,state,row.patch):
        key==='oem'?'Choose the exact stock model in Hardware':'Incompatible physical outputs'
    }
    return row
  })
}

export function projectPatch(s,state,key,value) {
  if (key==='outputs') {
    const channels=value.length
    const native=deviceFamily(value,state.config)??(s.native===2?2:channels)
    return {native,channels}
  }
  if (banks.includes(key)) {
    const ch=banks.indexOf(key),limiters=s.limiters.slice()
    limiters[ch]={...state.config.outputs[ch]}
    return {limiters}
  }
  if (key==='startupCdb') return value===null?{last:true}:{last:false,startup:value/100}
  return {[key]:value}
}

// Project families do not identify a physical module or amplifier. Never guess a stock code.
export function projectSetup(state,s,hardware) {
  if (!hardware) {
    const power={startupCdb:s.last?null:toCdb(s.startup),standby:s.standby,detect:s.detect,softclip:s.softclip}
    for (const k of ['standbyMode','wakeOnLine']) if (s[k]!==undefined) power[k]=s[k]
    return power
  }
  const {config:c}=state
  const layout=outputPatch(state,channelNumbers(s).join(''))
  if (!layout)
    throw new Error('Project outputs do not match the physical banks. Set CH3 explicitly.')
  if (!s.oem && c.oem) throw new Error('Select the exact stock module type manually.')
  return {moduleCode:s.oem?fusion.oemCode:c.moduleCode,...layout,stereo:s.stereo,...(s.fanEnabled===undefined?{}:{fanEnabled:s.fanEnabled})}
}

export async function writeSettings(link,section,patch,base,serial) {
  if (section==='hardware') {
    if (await link.configure(patch,base,serial)) return 'Hardware readback matched. DSP activation is unverified.'
  } else if (section==='power') {
    if (await link.apply(patch,base.status,serial)) return 'Power readback matched in controller RAM. Storage is unverified.'
  } else throw new Error('Unknown device settings.')
  return 'No changes to send.'
}

export function plan(imports,writes) {
  const hardware={},power={},warnings=[]
  for (const row of writes) Object.assign(row.group==='power'?power:hardware,row.patch)
  if (imports.includes('outputs')) warnings.push('Output layout changes affect all presets. Check splits and output labels.')
  if (Object.keys(hardware).length) warnings.push('Writes the full hardware block to EEPROM. Some changes take effect at DSP start-up.')
  if (hardware.fanEnabled===false) warnings.push('Check cooling before disabling the fan.')
  if (power.softclip===false) warnings.push('This disables soft clipping.')
  if (Object.keys(power).length) warnings.push('Power settings may persist. Readback checks controller RAM.')
  return {power,hardware,warnings}
}

export async function write(link,plan,base,serial,sent) {
  for (const section of ['power','hardware']) {
    const patch=plan[section]
    if (Object.keys(patch).length) sent.push(await writeSettings(link,section,patch,base,serial))
  }
}
