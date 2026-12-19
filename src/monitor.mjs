import { $, btn, esc, icon, line, notify, select, tool } from './ui.mjs'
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

function volumeControl({volume:[min,max]},withMute=false) {
  return `<div class="usb-volume">
    <label>Device volume · dB<input name="volumeCdb" type="number" min="${min}" max="${max}" step="0.01" required></label>
    <input aria-label="Device volume in dB" name="slider" type="range" min="${min}" max="${max}" step="0.1">
    ${withMute?btn('mute','','Mute','secondary'):''}
    <small class="warning" hidden>Changing volume may unmute this module.</small>
  </div>`
}

function controls({identity:id,status:s},preset,{profile,hid}) {
  const mute=(name,label)=>`<label class="choice"><input data-act="mute" name="${name}" type="checkbox">${label}</label>`
  return `${volumeControl(profile)}
    <div class="usb-mutes" role="group" aria-label="Mute" title="Applies immediately">
      <span>Mute</span>${mute('mute','Master')}${hid.muteChannels(id).map(n=>mute('ch'+n,'CH'+n)).join('')}
    </div>
    <fieldset class="details usb-controls" aria-label="Device controls">
    <div class="columns">
      ${btn('usb-preset','','Use P'+preset,'secondary','title="Stage the preset selected in the editor"')}
      ${select('input',{...profile.controlInputs},s.presets[s.preset-1].code,'Input')}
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

export function bindVolume(link,mod,root,send) {
  const panel=root.querySelector('.usb-volume')
  if (!panel) return
  const {hid,profile}=driverFor(mod.profile)
  const number=panel.querySelector('[name=volumeCdb]'),slider=panel.querySelector('[name=slider]')
  const warning=panel.querySelector('.warning'),mute=panel.querySelector('[data-act=mute]')
  let editing
  function sync() {
    const {state,stale,sending}=link
    if (!state || !panel.isConnected) return
    const reason=stale?'Waiting for fresh status.':hid.controlReason(state,mod.system.serial)
    const busy=!!reason || !!drafts.get(link)?.saving
    const value=sending==='volume'?link.volumeTarget/100:state.status.volume
    number.disabled=slider.disabled=busy || !!sending && sending!=='volume'
    if (!editing) number.value=value.toFixed(2)
    slider.value=value
    warning.hidden=!profile.volumeMayUnmute || !state.status.mute
    if (mute) {
      mute.disabled=busy || !!sending
      mute.textContent=state.status.mute?'Unmute':'Mute'
      mute.title=reason || mute.textContent+' '+mod.name+' immediately'
    }
  }
  slider.oninput=()=>send(hid.toCdb(slider.valueAsNumber),link.state.status)
  // Keep partial numbers local and detect a remote change during typing.
  number.oninput=()=>{ editing??=link.state.status }
  number.onchange=()=>{
    const base=editing??link.state?.status
    editing=null
    if (base && !number.disabled) {
      if (number.validity.valid) send(hid.toCdb(number.valueAsNumber),base)
      else notify(number.validationMessage,true)
    }
    sync()
  }
  number.onkeydown=e=>{
    if (e.key==='Enter') number.blur()
    if (e.key==='Escape') { editing=null; sync(); number.blur() }
  }
  number.onblur=()=>{ editing=null; sync() }
  return sync
}

function describe(status,patch,{profile,hid}) {
  const preset=patch.preset??status.preset,old=hid.controlValues(status,preset)
  return Object.entries(patch).map(([key,v])=>{
    if (key==='preset') return `P${old[key]} → P${v}`
    return `P${preset} · ${profile.controlInputs[old[key]]} → ${profile.controlInputs[v]}`
  }).join(' · ')
}

export function bindControls(link,mod,root,chosen) {
  const driver=driverFor(mod.profile)
  const {controlValues,controlProblem}=driver.hid
  const panel=root.querySelector('.usb-controls')
  if (!panel) return
  const draft=drafts.get(link)??{patch:{}}
  drafts.set(link,draft)
  const fields=panel.elements
  const apply=panel.querySelector('[data-act=usb-apply]'),reset=panel.querySelector('[data-act=usb-reset]')
  const note=panel.querySelector('[role=status]')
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
    for (const box of root.querySelectorAll('.usb-mutes input')) {
      box.checked=values[box.name]
      box.disabled=link.stale || !!saving || !!link.sending
    }
    const problem=base && controlProblem(link.state,base,patch)
    panel.disabled=!!saving
    reset.disabled=!base
    apply.disabled=link.stale || !!link.sending || !base || !!problem
    const message=link.stale?'Waiting for fresh status. Device writes are paused.':
      saving?'Applying and reading back…':problem || draft.error || (base?describe(base,patch,driver):
      draft.result || 'The device may save input and preset changes.')
    note.classList.toggle('warning',!!(link.stale || problem || draft.error))
    if (note.textContent!==message) note.textContent=message
  }
  draft.sync=sync
  panel.querySelector('[data-act=usb-preset]').onclick=()=>edit('preset',chosen)
  fields.input.oninput=()=>edit('input',Number(fields.input.value))
  function edit(key,value) {
    const {status}=link.state
    draft.base??=status
    const {patch,base}=draft
    // Input belongs only to the preset shown. Never write a hidden preset edit.
    if (key==='preset') delete patch.input
    if (value===controlValues(status,patch.preset??base.preset)[key]) delete patch[key]
    else patch[key]=value
    if (!Object.keys(patch).length) draft.base=null
    draft.result=draft.error=''
    sync()
  }
  const clear=message=>{
    Object.assign(draft,{base:null,patch:{},result:message,error:''})
    draft.sync()
  }
  reset.onclick=()=>clear('')
  apply.onclick=async()=>{
    if (!draft.base || draft.saving) return
    draft.saving=true
    sync()
    link.syncVolume?.()
    try {
      const written=await link.apply(draft.patch,draft.base,mod.system.serial)
      clear(written?'Device readback matched. Storage not verified.':'No changes to send.')
    } catch (e) {
      draft.error=e.message
    } finally {
      draft.saving=false
      draft.sync()
      link.syncVolume?.()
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
    return row('Preset '+(i+1),p.input+' · EQ '+yes(p.eq)+' · '+db(p.offset)+(p.adcDigitalOut?' · ADC out':'')+
      (locks.length?' · UART lock · '+locks.join(', '):''))
  }).join('')+
    Object.entries(profile.moduleOptions).map(([key,{label,choices}])=>row(label,choices[s[key]]??'Reserved ('+s[key]+')')).join('')+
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

export function bindSettings(link,mod) {
  const playback=$('#inspector .usb-playback')
  if (playback) {
    playback.hidden=!link?.state
    playback.innerHTML=link?.state?volumeControl(driverFor(mod.profile).profile,true):''
  }
  const load=$('#load-limiter')
  if (load) {
    load.hidden=!link?.state
    load.onclick=()=>load.dispatchEvent(new CustomEvent('snapshot',{detail:link.protocol.deviceLimiter(link.state)}))
  }
}

export function updateSettings(m,link) {
  const load=$('#load-limiter')
  if (load) {
    const {hid,dsp}=driverFor(m.profile)
    const problem=link.stale?'Waiting for fresh status.':hid.controlReason(link.state,m.system.serial) ||
      (!dsp.validLimiter(hid.deviceLimiter(link.state))?'Check the stored limiter values in Monitor.':'')
    load.disabled=!!problem
    load.title=problem || 'Preview the last device read for all channels. Softclip stays separate.'
  }
}

export const signalTitle='Requested preset · active input · applied volume'
export function signal({status:s}) {
  return {text:`P${s.preset} · ${s.active} · ${s.mute?'Muted':s.applied.toFixed(1)+' dB'}${s.faults?' · Fault':s.warnings?' · Warning':''}`,
    warning:!!(s.faults || s.warnings)}
}
