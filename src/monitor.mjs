import { $, btn, esc, icon, line, select, tool } from './ui.mjs'
import { activeCount } from './routing.mjs'
import { driverFor } from './drivers.mjs'

const hex=n=>'0x'+n.toString(16).padStart(2,'0').toUpperCase()
const db=n=>n.toFixed(2)+' dB'
const yes=b=>b==null?'Unknown':b?'On':'Off'
const row=(label,value)=>line(label,esc(value))
const flags=(n,names)=>[...names.filter((_,i)=>n&(1<<i)),...(n>>names.length?[hex(n)]:[])]

function meter(label,value) {
  const pct=value==null?0:Math.min(100,Math.max(0,100+value*100/72))
  return `<div class="usb-meter"><span>${label}</span><div><i style="width:${pct}%"></i></div>
    <output>${value==null?'—':value.toFixed(1)+' dB'}</output></div>`
}

export function monitor({status:s,identity:id},{profile,hid}) {
  const faults=flags(s.faults,profile.faults),warnings=flags(s.warnings,profile.warnings)
  const muted=hid.muteChannels(id).filter(n=>s.muted[n-1]).map(n=>'CH'+n)
  return `
    <div class="usb-overview">
      <div><small>Preset request</small><strong>P${s.preset}</strong></div>
      <div><small>Active input</small><strong>${esc(s.active)}</strong></div>
      <div><small>Applied volume</small><strong>${db(s.applied)}</strong></div>
    </div>
    <div class="usb-meters" title="Peak levels · 0 dB at a raw value of ${profile.meterReference}">
      ${meter('Input',s.inputDb)}${meter('Output',s.outputDb)}
    </div>
    ${row('Input setting · signal',s.input+' · '+(s.signal?'Present':'No signal'))}
    ${row('Volume request',db(s.volume))}
    ${row('Mute',[...(s.mute?['Master']:[]),...muted].join(', ')||'Off')}
    ${row('Temperature · fan (raw)',s.temperatures.join(' / ')+' · '+s.fan)}
    <div class="usb-health ${faults.length || warnings.length?'warning':''}">
      ${faults.length?'Faults · '+faults.join(', '):'No faults'}${warnings.length?' · Warnings · '+warnings.join(', '):''}
    </div>`
}

function controls({identity:id,status:s},preset,{profile,hid}) {
  const mute=(name,label)=>`<label class="choice"><input name="${name}" type="checkbox">${label}</label>`
  return `<fieldset class="details usb-controls" aria-label="Device controls">
    <div class="columns">
      ${btn('usb-preset','','Use P'+preset,'secondary','title="Stage the preset selected in the editor"')}
      ${select('input',{...profile.controlInputs},s.presets[s.preset-1].code,'Input')}
      <label>Volume · dB<input name="volumeCdb" type="number" min="${profile.volume[0]}" max="${profile.volume[1]}" step="0.01" required></label>
    </div>
    <input aria-label="Device volume in dB" name="slider" type="range" min="${profile.volume[0]}" max="${profile.volume[1]}" step="0.1">
    <div class="usb-mutes" role="group" aria-label="Mute">
      <span>Mute</span>${mute('mute','Master')}${hid.muteChannels(id).map(n=>mute('ch'+n,'CH'+n)).join('')}
    </div>
    <p role="status"></p>
    <div class="actions">
      <small>Device only</small><span class="spacer"></span>
      ${btn('usb-reset','','Reset','secondary','disabled')}
      ${btn('usb-apply','','Apply to device','primary','disabled')}
    </div>
  </fieldset>`
}

// Each USB connection owns its pending edits, even when viewing the other speaker.
const drafts=new WeakMap()

function describe(status,patch,{profile,hid}) {
  const preset=patch.preset??status.preset,old=hid.controlValues(status,preset)
  return Object.entries(patch).map(([key,v])=>{
    if (key==='volumeCdb') return `${db(old[key]/100)} → ${db(v/100)}`
    if (key==='preset') return `P${old[key]} → P${v}`
    if (key==='input') return `P${preset} · ${profile.controlInputs[old[key]]} → ${profile.controlInputs[v]}`
    return (key==='mute'?'Master':key.toUpperCase())+(v?' mute':' unmute')
  }).join(' · ')
}

export function bindControls(link,mod,root,chosen) {
  const driver=driverFor(mod.profile)
  const {controlValues,controlProblem,toCdb}=driver.hid
  const panel=root.querySelector('.usb-controls')
  if (!panel) return
  const draft=drafts.get(link)??{patch:{}}
  drafts.set(link,draft)
  const fields=panel.elements,volume=fields.volumeCdb
  const apply=panel.querySelector('[data-act=usb-apply]'),reset=panel.querySelector('[data-act=usb-reset]')
  const note=panel.querySelector('[role=status]')
  let focusedStatus
  function sync() {
    if (!link.state || !panel.isConnected) return
    const {status}=link.state,{base,patch,saving}=draft
    const preset=patch.preset??base?.preset??status.preset
    const values={...controlValues(status,preset),...patch}
    const choose=panel.querySelector('[data-act=usb-preset]')
    choose.textContent=patch.preset?'P'+patch.preset+' staged':'Use P'+chosen
    choose.disabled=!!patch.preset || chosen===preset
    fields.input.closest('label').firstChild.textContent='Input · P'+preset
    fields.input.value=values.input
    if (document.activeElement!==volume && Number.isFinite(values.volumeCdb))
      volume.value=(values.volumeCdb/100).toFixed(2)
    fields.slider.value=Number.isFinite(values.volumeCdb)?values.volumeCdb/100:status.volume
    for (const box of panel.querySelectorAll('input[type=checkbox]')) box.checked=values[box.name]
    const problem=base && controlProblem(link.state,base,patch)
    panel.disabled=!!saving
    reset.disabled=!base
    apply.disabled=link.stale || !base || !!problem
    const message=link.stale?'Waiting for fresh status. Device writes are paused.':
      saving?'Applying and reading back…':problem || draft.error || (base?describe(base,patch,driver):
      draft.result || 'The device may save volume, input and preset changes.')
    note.classList.toggle('warning',!!(link.stale || problem || draft.error))
    if (note.textContent!==message) note.textContent=message
  }
  draft.sync=sync
  panel.querySelector('[data-act=usb-preset]').onclick=()=>edit('preset',chosen)
  panel.oninput=({target:el})=>{
    const key=el===fields.slider?'volumeCdb':el.name
    const value=key==='volumeCdb'?(el.validity.valid?toCdb(el.valueAsNumber):NaN):
      el.type==='checkbox'?el.checked:Number(el.value)
    edit(key,value,el===volume && focusedStatus)
  }
  function edit(key,value,atFocus) {
    const {status}=link.state
    draft.base??=atFocus || status
    const {patch,base}=draft
    // Input belongs only to the preset shown. Never write a hidden preset edit.
    if (key==='preset') delete patch.input
    if (value===controlValues(status,patch.preset??base.preset)[key]) delete patch[key]
    else patch[key]=value
    if (!Object.keys(patch).length) draft.base=null
    draft.result=draft.error=''
    sync()
  }
  volume.onfocus=()=>{ focusedStatus=link.state.status }
  volume.onblur=()=>{ focusedStatus=null; sync() }
  const clear=message=>{
    Object.assign(draft,{base:null,patch:{},result:message,error:''})
    draft.sync()
  }
  reset.onclick=()=>clear('')
  apply.onclick=async()=>{
    if (!draft.base || draft.saving) return
    draft.saving=true
    sync()
    try {
      const written=await link.apply(draft.patch,draft.base,mod.system.serial)
      clear(written?'Device readback matched. Storage not verified.':'No changes to send.')
    } catch (e) {
      draft.error=e.message
    } finally {
      draft.saving=false
      draft.sync()
    }
  }
  sync()
  return sync
}

function limiterReadout(state,{profile,dsp,hid}) {
  const model=hid.deviceLimiter(state)
  const values=model.limiters.map((_,i)=>dsp.limiter.values(model,i+1))
  const line=(name,read)=>`<tr><th>${name}</th>${values.map((v,i)=>`<td>${read(v,i)??'—'}</td>`).join('')}</tr>`
  return `<table class="usb-limits">
    <thead><tr><th>Output${model.bridged?' · BTL':''}</th>${profile.outputs.map(n=>'<th>CH'+n+'</th>').join('')}</tr></thead>
    <tbody>
      ${line('Load · Ω',v=>v.ohms)}
      ${line('Max power · W',v=>v.watts)}
      ${line('Threshold · W',v=>v.power==null?'—':`<span class="${v.mismatch?'warning':''}">${v.power.toFixed(2)}</span>`)}
      ${line('V RMS',v=>v.volts?.toFixed(3))}
      ${line('Attack · ms',v=>v.attack?.toFixed(3))}
      ${line('Release · ms',v=>v.release?.toFixed(3))}
      ${['threshold','attack','release'].map(k=>line(k[0].toUpperCase()+k.slice(1)+' · DSP',(_,i)=>model.limiters[i][k].toFixed(8))).join('')}
    </tbody>
  </table>
  ${values.some(v=>v.mismatch)?'<small class="warning">Highlighted thresholds differ from the stored power ratings.</small>':''}
  <small>Power, voltage and times are calculated from the stored coefficients for all DSP banks.</small>`
}

export function devicePanel(mod,link,preset=1) {
  return `<div class="heading">${icon('speaker')}<h2>${esc(mod.name)}</h2><span class="spacer"></span>
      ${btn('monitor-config','chip','Config','secondary')}
    </div>
    <div class="form-body usb-body">${board(link.state,mod,preset)}</div>
    <div class="commit actions">
      ${tool('usb-log','save','Download diagnostic log without serial numbers')}
      <small class="usb-time" title="Last status received"></small><span class="spacer"></span>
      ${btn('usb-refresh','','Refresh','secondary')}
      ${btn('usb-disconnect','unplug','Disconnect','secondary')}
    </div>`
}

function board(state,mod,preset) {
  const {identity:id,config:c,status:s}=state
  const driver=driverFor(mod.profile)
  const reason=driver.hid.controlReason(state,mod.system.serial)
  const mismatch=[]
  if (mod.system.serial && mod.system.serial!==state.serial)
    mismatch.push(state.serial?'Serial differs from the project reference.':'Cannot verify the project serial.')
  if (activeCount(mod)!==id.outputs)
    mismatch.push(`Device reports ${id.outputs} outputs. Project uses ${activeCount(mod)}.`)
  if (reason) mismatch.push(reason)
  return `
    <div class="usb-identity">
      <div><strong>${esc(c.model)} · ${esc(c.amplifier)}</strong>
        <small>${esc(driver.hid.info(state).firmware)}</small>
      </div>
      <span class="usb-badge">${reason?'Read only':'Device controls'}</span>
    </div>
    ${row('Serial',state.serial||'Unavailable')}
    ${mismatch.length?`<div class="usb-warning"><p class="warning">${mismatch.join(' ')}</p></div>`:''}
    ${reason?'':controls(state,preset,driver)}
    <div class="details usb-live">${monitor(state,driver)}</div>
    <details class="advanced" open>
      <summary>Device configuration</summary>
      <div class="usb-list">
        ${row('Product name',state.product||'—')}
        ${row('OEM name',state.oem||'—')}
        ${row('Detected hardware · module',hex(id.hardware)+' · '+c.moduleCode)}
        ${row('Reported outputs · CH3',id.outputs+' · '+yes(id.third))}
        ${row('OEM · StereoDSP',yes(c.oem)+' · '+yes(c.stereo))}
        ${row('Fan enabled',yes(c.fanEnabled))}
        ${row('Temperature · peak setpoints (raw)',c.temperatureSetpoint+' · '+c.peakSetpoint)}
      </div>
    </details>
    <details class="advanced">
      <summary>Presets &amp; power</summary>
      <div class="usb-list usb-options">${deviceOptions(s,driver.profile)}</div>
    </details>
    <details class="advanced">
      <summary>Limiter · ratings &amp; thresholds</summary>
      <div class="usb-limiter" data-bridged="${s.bridged}">${limiterReadout(state,driver)}</div>
    </details>
    <small>The graphs show project filters. USB controls affect this device only.</small>`
}

function deviceOptions(s,profile) {
  return s.presets.map((p,i)=>{
    const locks=[p.lockVolume?'volume':'',p.lockSource?'input':''].filter(Boolean)
    return row('Preset '+(i+1),p.input+' · EQ '+yes(p.eq)+' · '+db(p.offset)+
      (locks.length?' · UART lock · '+locks.join(', '):''))
  }).join('')+
    row('Bridge · softclip',yes(s.bridged)+' · '+yes(s.softclip))+
    row('Start-up volume',s.startup==null?'Last volume':db(s.startup))+
    row('Detection · standby',yes(s.detect)+' · '+s.standby+' min')+
    row('Standby mode · wake on line',(profile.standbyModes[s.standbyMode]??'Unknown')+' · '+yes(s.wakeOnLine))
}

export function refresh(card,link,mod) {
  const driver=driverFor(mod.profile)
  const {status:s}=link.state
  card.querySelector('.usb-live').innerHTML=monitor(link.state,driver)
  card.querySelector('.usb-options').innerHTML=deviceOptions(s,driver.profile)
  const limiter=card.querySelector('.usb-limiter')
  if (limiter.dataset.bridged!==String(s.bridged)) {
    limiter.dataset.bridged=s.bridged
    limiter.innerHTML=limiterReadout(link.state,driver)
  }
}

export function bindSettings(link) {
  const load=$('#load-limiter')
  if (load) {
    load.hidden=!link?.state
    load.onclick=()=>load.dispatchEvent(new CustomEvent('snapshot',{detail:link.protocol.deviceLimiter(link.state)}))
  }
}

export function updateSettings(m,link) {
  const {stale}=link
  const {hid,dsp}=driverFor(m.profile)
  const load=$('#load-limiter')
  if (load) {
    const reason=stale?'Waiting for fresh status.':hid.controlReason(link.state,m.system.serial) ||
      (!dsp.validLimiter(hid.deviceLimiter(link.state))?'Check the stored limiter values in Monitor.':'')
    load.disabled=!!reason
    load.title=reason || 'Preview the last device read for all channels. Softclip stays separate.'
  }
}

export const signalTitle='Requested preset · active input · applied volume'
export function signal({status:s}) {
  return {text:`P${s.preset} · ${s.active} · ${s.mute?'Muted':s.applied.toFixed(1)+' dB'}${s.faults?' · Fault':s.warnings?' · Warning':''}`,
    warning:!!(s.faults || s.warnings)}
}
