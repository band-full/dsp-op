import { check, createProject, uid, unlink, applyCrossover, validate, draft } from './project.mjs'
import { slots, sectionLimit } from './dsp.mjs'
import { corrections, correctionMode } from './crossover.mjs'
import { driverFor, profileFor } from './drivers.mjs'
import { activeCount, sameLayout, channelNumbers, outputName } from './routing.mjs'

export function matches(p,serial,profileId) {
  return p.modules.flatMap((m,i)=>serial && m.profile===profileId && m.system.serial===serial?[i]:[])
}

function remapLinks(preset,ids) {
  return preset.links.map(l=>({field:l.field,ids:l.ids.map(id=>ids.get(id)).filter(Boolean)}))
    .filter(l=>l.ids.length>1)
}

export function addModule(p,name,{profile,outputs,source}) {
  const blank=source==null?createProject({profile,count:1,outputs}):null
  const m=blank?.modules[0]??structuredClone(p.modules[source])
  m.id=uid()
  m.name=name
  m.system.serial=''
  p.modules.push(m)
  for (const [i,preset] of p.presets.entries()) {
    const bank=blank?.presets[i].banks[0]??structuredClone(preset.banks[source])
    const ids=new Map()
    for (const path of bank.paths) for (const item of [path,...path.filters]) {
      ids.set(item.id,uid())
      item.id=ids.get(item.id)
    }
    preset.banks.push(bank)
    preset.links.push(...remapLinks(preset,ids))
  }
  return p.modules.length-1
}

export function removeModule(p,i) {
  check(p.modules[i] && p.modules.length>1,'Keep at least one module in the project.')
  p.modules.splice(i,1)
  for (const preset of p.presets) {
    const [bank]=preset.banks.splice(i,1)
    unlink(preset,bank.paths.flatMap(path=>[path.id,...path.filters.map(f=>f.id)]))
  }
  p.assets=p.assets.filter(a=>a.m!==i).map(a=>a.m>i?{...a,m:a.m-1}:a)
}

export function sameBank(profile,a,b,common=false) {
  const {coefficientBytes}=driverFor(profile.id).dsp
  const n=common?profile.common:profile.channel
  const right=coefficientBytes(b,n)
  return coefficientBytes(a,n).every((v,i)=>v===right[i])
}

const identical=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const titles={startup:'Start-up volume',last:'Use last volume',standby:'Standby delay',standbyMode:'Standby mode',
  detect:'Signal detection',wakeOnLine:'Wake on line'}
function describeSetting(key,a,b,profile) {
  const option=profile.moduleOptions[key]
  const display=v=>{
    if (v===undefined) return 'Unspecified'
    if (option) return option.choices[v]
    if (typeof v==='boolean') return v?'On':'Off'
    if (key==='standbyMode') return profile.standbyModes[v]
    return v+({startup:' dB',standby:' min'}[key]??'')
  }
  return (option?.label??titles[key])+' · '+display(a)+' → '+display(b)
}

function copySystem(a,b,channels,{power,limiters,dac},changes) {
  const sys=b.system,profile=profileFor(b)
  const keys=power?['startup','standby','detect','last','standbyMode','wakeOnLine']:[]
  for (const [k,{group}] of Object.entries(profile.moduleOptions))
    if (power && group==='power' || dac && group==='dac') keys.push(k)
  for (const k of keys) {
    if (a.system[k]!==undefined && sys[k]!==a.system[k]) {
      changes.push(describeSetting(k,sys[k],a.system[k],profile))
      sys[k]=a.system[k]
    }
  }
  if (limiters && sys.softclip!==a.system.softclip) {
    sys.softclip=a.system.softclip
    changes.push('Softclip · '+(sys.softclip?'On':'Off'))
  }
  if (limiters) for (const [src,c] of channels) {
    const value=a.system.limiters[channelNumbers(a)[src-1]-1]
    const target=channelNumbers(b)[c-1]-1
    if (identical(value,sys.limiters[target])) continue
    changes.push(outputName(b,c)+' · limiter')
    sys.limiters[target]={...value}
  }
}

function copyRouting(src,dst,channels,note,profile) {
  const mix=structuredClone(dst.mix)
  for (const [i,c] of channels) mix[c-1]=[...src.mix[i-1]]
  if (src.input!==dst.input || !identical(dst.mix,mix)) {
    Object.assign(dst,{input:src.input,mix})
    note(src.input+' · '+dst.source)
  }
  for (const [key,initial] of Object.entries(profile.presetDefaults)) {
    const value=src[key]??initial
    if (value===(dst[key]??initial)) continue
    dst[key]=value
    note(key==='volumeOffset'?'Volume offset · '+value+' dB':profile.presetFlags[key]+' · '+(value?'On':'Off'))
  }
}

function design(path,limit) {
  const rows=slots(path.filters,limit)
  return path.filters.filter(f=>!f.xo).map(f=>{
    const {id,...copy}=f
    return {...structuredClone(copy),slot:rows.indexOf(f)+1}
  }).sort((a,b)=>a.slot-b.slot)
}
function describe(key,a,b) {
  const display=v=>key==='inverted'?(v?'On':'Off'):v+(key==='trim'?' dB':' ms')
  const titles={trim:'Gain',delay:'Delay',inverted:'Inverted polarity'}
  return titles[key]+' · '+display(a)+' → '+display(b)
}

// Work on a private draft. Keep the receiver's identity, measurements and
// unchecked settings. Never propagate replacements into a third module.
export function copySettings(p,from,to,options) {
  const {presets,mapping,common,filters,levels,crossover,routing}=options
  const a=p.modules[from],b=p.modules[to],next=draft(p),changes=[]
  check(a && b && a!==b && a.profile===b.profile,'Choose two different modules with compatible profiles.')
  check(mapping.length===activeCount(b) && mapping.every(n=>Number.isInteger(n) && n>=0 && n<=activeCount(a)),
    'Check the output mapping.')
  check(!crossover || (sameLayout(a,b) && mapping.every((v,i)=>v===i+1)),
    'Copying a split needs the same output layout and order.')
  const profile=profileFor(a)
  const channels=mapping.flatMap((src,i)=>src?[[src,i+1]]:[])
  copySystem(a,next.modules[to],channels,options,changes)
  if (routing && presets.length) {
    const route=next.presets[presets[0]].banks[from].source
    if (next.presets.some(pr=>pr.banks[to].source!==route)) {
      for (const pr of next.presets) pr.banks[to].source=route
      changes.push('Digital route · all presets · '+route)
    }
  }
  for (const pi of presets) {
    const preset=next.presets[pi],src=preset.banks[from],dst=preset.banks[to]
    const note=label=>changes.push(`P${pi+1} · ${label}`)
    if (routing) copyRouting(src,dst,channels,note,profile)
    if (common && !!src.paths[0].bypass!==!!dst.paths[0].bypass) {
      dst.paths[0].bypass=!!src.paths[0].bypass
      note('Common EQ '+(dst.paths[0].bypass?'bypassed':'enabled'))
    }
    const split=crossover && !identical(src.xo,dst.xo)
    if (split) applyCrossover(next,pi,[to],null)
    for (const [i,c] of [[0,0],...channels]) {
      const source=src.paths[i],target=dst.paths[c],label=outputName(b,c)
      if (c && levels) for (const key of ['trim','delay','inverted']) {
        const old=target[key],value=source[key]
        if (old===value) continue
        unlink(preset,[target.id],key)
        target[key]=value
        note(label+' · '+describe(key,old,value))
      }
      if (!(c?filters:common)) continue
      const limit=sectionLimit(profile,c)
      const before=design(target,limit),after=design(source,limit),oldRows=slots(before,limit)
      const changed=slots(after,limit).flatMap((f,k)=>identical(f,oldRows[k])?[]:[k+1])
      if (!changed.length) continue
      const original=p.presets[pi].banks[to].paths[c]
      const equivalent=sameBank(profile,{...original,filters:before},{...target,filters:after},!c)
      const rows=slots(target.filters,limit)
      const replaced=target.filters.filter(f=>!f.xo && changed.includes(rows.indexOf(f)+1))
      unlink(preset,replaced.map(f=>f.id))
      target.filters=[...target.filters.filter(f=>f.xo),
        ...after.map(f=>({...f,id:changed.includes(f.slot)?uid():rows[f.slot-1].id}))]
      note(`${label} · EQ sections ${changed.join(', ')}${equivalent?' · same DSP words':''}`)
    }
    if (split) {
      applyCrossover(next,pi,[to],src.xo)
      const mode=correctionMode(src.xo)
      const splits=src.xo?.edges.map(e=>e?e.hz+' Hz':'Manual').join(' / ')??'Manual'
      note('Crossover · '+splits+(mode?' · '+corrections[mode]:''))
    }
  }
  return {next:validate(next,false),changes}
}
