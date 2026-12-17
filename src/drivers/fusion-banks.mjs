import fusion from '../profiles/fusion.mjs'
import { assignSlots, isLR4, slots, stable, unity } from '../dsp.mjs'
import { check, newBiquad, newFilter, unlink } from '../project.mjs'
import { channelNumbers } from '../routing.mjs'
import { coefficientBytes, coefficientValue, commonEQBytes, eqCRC, mixWord, samples } from './fusion.mjs'
import { controlValues, muteChannels, toCdb, validVolume } from './fusion-hid.mjs'

const view=image=>new DataView(image.buffer,image.byteOffset,image.byteLength)
const channelImage=path=>{
  const image=new Uint8Array(304)
  view(image).setUint16(0,samples(path.delay),true)
  image.set(coefficientBytes(path,fusion.channel),4)
  return image
}
function coefficients(image,at) {
  const d=view(image)
  return [2,1,0,4,3].map((j,i)=>coefficientValue(d.getInt32(at+4*j,true))*(i<3?1:-1))
}
const flat=row=>unity.every((v,i)=>v===row[i])
// Unity has no tunable parameters, except for a bypassed Common EQ filter.
const sectionKey=(row,f)=>JSON.stringify(f && !f.enabled?[f.type,f.frequency,f.q,f.gain]:row)
const sameRow=(a,b)=>a.every((v,i)=>v===b[i])

// Editor records are rounded independently. Only use one if it reproduces all five words.
function commonFilter(image,index,row) {
  const at=180+index*8,d=view(image)
  const type=['PK','LS','HS'][image[at]&7]
  const hz=(d.getUint32(at,true)>>>8)/100,q=d.getInt16(at+4,true)/1000
  if (!type || hz<fusion.minFrequency || hz>=fusion.rate/2 || q<=0) return
  const filter={type,frequency:hz,gain:d.getInt16(at+6,true)/1000,q,enabled:!!(image[at]&128)}
  if (!filter.gain && (!filter.enabled || flat(row))) return
  try {
    if (sameRow(coefficients(coefficientBytes({filters:[filter]},1),0),row)) return filter
  } catch { /* use the actual DSP words */ }
}

const onOff=v=>v?'On':'Off'
const delayLabel=n=>Number((n*1000/fusion.rate).toFixed(4))+' ms · '+n+' samples'
const readable=row=>flat(row)?'Unity':'BQ · '+row.map(v=>Number(v.toPrecision(6))).join(', ')
function describe(row,filter) {
  if (!filter || filter.type==='BQ') return readable(row)
  return (filter.enabled?'':'Off · ')+filter.type+' '+filter.frequency+' Hz'+
    (['PK','LS','HS'].includes(filter.type)?' · '+filter.gain+' dB':'')+(filter.q?' · Q '+Number(filter.q.toPrecision(5)):'')
}

function sections(bank,path,remote,ch) {
  const count=ch?fusion.channel:fusion.common,d=view(remote)
  const local=path && (ch?channelImage(path):commonEQBytes(path))
  const headerOK=ch?remote[2]!==255 && remote[3]!==255:eqCRC(remote)===d.getUint16(254,true)
  const title=ch?'CH'+ch:'Common EQ'
  const base={bank,ch,available:true,bulkWrite:!!path,live:!!path}
  if (!headerOK) return [{...base,key:bank,label:title,local:path?'Replace bank':undefined,
    remote:ch?'Uninitialised channel':'Invalid EQ checksum',image:local,writeOnly:true,bulkWrite:false,live:false}]
  const rows=[],layout=path && slots(path.filters,count)
  if (ch && (path || d.getUint16(0,true))) rows.push({...base,key:bank+'delay',label:title+' delay',local:path && samples(path.delay),
    remote:d.getUint16(0,true),format:delayLabel,at:0,bytes:2,image:local})
  for (let index=0;index<count;index++) {
    const at=(ch?4:0)+index*20
    const a=path && coefficients(local,at),b=coefficients(remote,at)
    if (!path && flat(b)) continue
    const filter=ch?undefined:commonFilter(remote,index,b)
    const disabled=!ch && a && flat(a)?commonFilter(local,index,a):undefined
    const label=title+' · '+(index+1)+(ch && !index?' + gain / polarity':'')
    const gain=ch && !index && path && (path.trim || path.inverted)?
      ' · '+path.trim+' dB'+(path.inverted?' · inverted':''):''
    rows.push({...base,key:bank+'s'+(index+1),label,index,at,bytes:20,image:local,filter,
      local:a && sectionKey(a,disabled),remote:sectionKey(b,filter),values:b,writeOnly:!stable(b),
      localText:a && describe(a,layout[index])+gain,remoteText:describe(b,filter)})
  }
  return rows
}

export function presetFields(project,i,state) {
  const mod=project.modules[i],s=mod.system,{banks,status}=state
  const channels=channelNumbers(mod),physical=muteChannels(state.identity)
  const current=controlValues(status),rows=[]
  const control=(group,key,label,local,format,bulkWrite=true)=>{
    const remote=current[key]
    rows.push({group,pi:group==='playback'?undefined:Number(group.slice(1))-1,
      key,label,local,remote,format,available:remote!==undefined,bulkWrite,
      live:true,patch:{[key]:local},control:true})
  }
  if (validVolume(current.volumeCdb)) control('playback','volumeCdb','Master volume',toCdb(s.master),v=>v/100+' dB',false)
  control('playback','mute','Master mute',s.mute,onOff,false)
  const routes=project.presets.map(p=>p.banks[i].source).filter(source=>source!=='Analog')
  const digital=fusion.digitalRoutes
  if (digital[current.route]) {
    const route=routes.length && routes.every(v=>v===routes[0])?digital.indexOf(routes[0]):undefined
    control('playback','route','Digital route · all presets',route,n=>digital[n])
    rows.at(-1).live=route!==3 && current.route!==3
    if (route===undefined) rows.at(-1).blocked='Choose one digital route for all presets in Input.'
  }
  for (const [pi,preset] of project.presets.entries()) {
    const n=pi+1,group='p'+n,b=preset.banks[i]
    const input=b.input==='Digital'?0:fusion.controlInputs.indexOf(b.input)
    if (fusion.controlInputs[current['input'+n]]) control(group,'input'+n,'Input',input,v=>fusion.controlInputs[v])
    control(group,'eq'+n,'Common EQ enabled',!b.paths[0].bypass,onOff)
    for (const ch of [0,...physical]) {
      const key=group+'c'+ch,image=banks[key]
      const c=ch?channels.indexOf(ch)+1:0,missing=ch && !c
      const path=b.paths[missing?physical.indexOf(ch)+1:c]
      if (!image) continue
      if (ch && banks.mix && (s.oem && s.stereo || state.config.oem && state.config.stereo)) {
        const at=pi*12+(ch-1)*4
        const remote=[at,at+2].map(offset=>view(banks.mix).getInt16(offset,true)/fusion.mixScale)
        rows.push({group,pi,bank:'mix',ch,at,key:key+'mix',label:'CH'+ch+' · L / R',available:true,
          local:c?JSON.stringify(b.mix[c-1].map(mixWord)):undefined,remote:JSON.stringify(remote),
          format:v=>JSON.parse(v).join(' / '),writeOnly:remote.some(v=>Math.abs(v)>1),bulkWrite:!!c,live:false})
      }
      for (const row of sections(key,path,image,ch)) {
        row.pi=pi
        row.group=group
        if (missing) row.blocked='Import the device output layout first.'
        rows.push(row)
      }
    }
  }
  const route=rows.find(r=>r.key==='route')
  if (route?.local===3) route.requires=rows.filter(r=>r.bank==='mix').map(r=>r.key)
  return rows
}

function importSection(preset,bank,path,row,warnings) {
  const {index,ch,filter,values}=row
  const layout=assignSlots(path.filters,ch?fusion.channel:fusion.common)
  const old=layout[index]
  if (old?.xo) {
    for (const out of bank.paths) for (const f of out.filters) if (f.xo) {
      unlink(preset,[f.id])
      delete f.xo
    }
    delete bank.xo
    warnings.push(preset.name+' · Imported crossover sections become manual filters.')
  }
  if (old) {
    unlink(preset,[old.id])
    path.filters=path.filters.filter(f=>f!==old)
    if (isLR4(old.type)) {
      const half=newFilter(old.type.slice(0,2),old.frequency,0,Math.SQRT1_2)
      half.enabled=old.enabled
      half.slot=old.slot===index+1?index+2:index
      path.filters.push(half)
    }
  }
  let scalar=false
  if (ch && index===0) {
    unlink(preset,[path.id],'trim')
    unlink(preset,[path.id],'inverted')
    const gain=20*Math.log10(Math.abs(values[0]))
    scalar=values.slice(1).every(v=>v===0) && gain>=fusion.trim[0] && gain<=fusion.trim[1]
    path.trim=scalar?gain:0
    path.inverted=scalar && values[0]<0
    if (!scalar) warnings.push(preset.name+' · CH'+ch+' gain and polarity are included in biquad 1.')
  }
  if (!scalar && (filter || !flat(values))) {
    const f=filter?Object.assign(newFilter(),filter):newBiquad(values)
    f.slot=index+1
    path.filters.push(f)
  }
  path.filters.sort((a,b)=>a.slot-b.slot)
}

export function importPreset(project,i,state,row,warnings) {
  const mod=project.modules[i],{key,remote}=row
  if (key==='volumeCdb') mod.system.master=remote/100
  else if (key==='mute') mod.system.mute=remote
  else if (key==='route') {
    for (const preset of project.presets) preset.banks[i].source=fusion.digitalRoutes[remote]
  } else if (key.startsWith('input')) {
    const b=project.presets[Number(key.at(-1))-1].banks[i]
    b.input=remote?fusion.controlInputs[remote]:'Digital'
    if (b.source==='Analog') b.source=fusion.digitalRoutes[state.status.route]??'L + R'
  } else if (key.startsWith('eq')) {
    project.presets[Number(key.at(-1))-1].banks[i].paths[0].bypass=!remote
  } else {
    const preset=project.presets[row.pi],b=preset.banks[i]
    const c=row.ch?channelNumbers(mod).indexOf(row.ch)+1:0
    check(!row.ch || c,'Import the output layout before its channels.')
    const path=b.paths[c]
    if (row.bank==='mix') b.mix[c-1]=JSON.parse(remote)
    else if (row.index!==undefined) importSection(preset,b,path,row,warnings)
    else {
      unlink(preset,[path.id],'delay')
      path.delay=remote*1000/fusion.rate
    }
  }
}

// Start from the device bytes. Keep untouched slots, editor records and reserved data.
export function bankPatch(writes,banks) {
  const patch={}
  for (const row of writes) {
    const {bank,at,image,bytes,index}=row
    const out=patch[bank]??=banks[bank].slice()
    if (bank==='mix') {
      JSON.parse(row.local).forEach((v,j)=>view(out).setInt16(at+2*j,v*fusion.mixScale,true))
    } else if (at===undefined) out.set(image)
    else {
      out.set(image.subarray(at,at+bytes),at)
      if (!row.ch) {
        const start=180+index*8
        out.set(image.subarray(start,start+8),start)
        view(out).setUint16(254,eqCRC(out),true)
      }
    }
  }
  return patch
}
