import { btn, download, esc, field, line, modal, select, tool } from './ui.mjs'
import { driverFor } from './drivers.mjs'
import { trackDevice } from './analytics.mjs'

export const names={
  startupCdb:'Start-up volume',standby:'Standby delay',standbyMode:'Standby mode',
  detect:'Signal detection',wakeOnLine:'Wake on line',softclip:'Softclip',
  moduleCode:'Module type',third:'Third channel · CH3',stereo:'StereoDSP',fanEnabled:'Fan enabled',
}
const tick=(key,label=names[key])=>`<label class="choice"><input name="${key}" type="checkbox">${label}</label>`

const row=(label,value)=>line(label,esc(value))

export function deviceSummary(link,mod) {
  const state=link?.state
  if (!state) return row('USB device',link?.error?'Disconnected':'Offline')+
    (mod.system.serial?btn('device','usb','Connect to compare','secondary'):'')
  const reason=link.protocol.controlReason(state,mod.system.serial)
  const {model,outputs,firmware}=link.info
  return row('USB device',model+' · '+outputs+(outputs===1?' output':' outputs'))+
    row('Firmware',firmware)+
    (mod.system.serial && mod.system.serial===state.serial?'':row('Device serial',state.serial||'Unavailable'))+
    `<div class="usb-setup actions">${btn('sync','compare','Compare & sync','subtle')}${btn('monitor','level','Monitor','secondary')}</div>`+
    (reason?'<p class="warning">'+esc(reason)+'</p>':
      `<details class="advanced"><summary>Direct device controls</summary>${setupButtons()}</details>`)
}

function setupButtons() {
  return `<div class="actions usb-setup">
    ${btn('usb-setup','sliders','Power &amp; options…','secondary','data-section="power"')}
    ${btn('usb-setup','chip','Hardware…','secondary','data-section="hardware"')}
  </div>`
}

export function display(profile,key,v) {
  if (v===undefined) return 'Unspecified'
  if (key==='moduleCode') return profile.models[v]
  if (key==='startupCdb') return v===null?'Last volume':(v/100).toFixed(2)+' dB'
  if (key==='standby') return v+' min'
  if (key==='standbyMode') return profile.standbyModes[v]??'Unknown'
  return v?'On':'Off'
}

function powerFields(profile) {
  return `<div class="columns">
      ${field('startupCdb','','Start-up volume · dB',`type="number" step="0.01" min="${profile.volume[0]}" max="${profile.volume[1]}"`)}
      ${field('standby','','Standby delay · min',`type="number" min="${profile.standby[0]}" max="${profile.standby[1]}"`)}
    </div>
    ${tick('last','Start at the last volume')}
    ${select('standbyMode',{...profile.standbyModes},0,names.standbyMode)}
    <div class="setup-flags">${tick('detect')}${tick('wakeOnLine')}${tick('softclip')}</div>
    <small>The controller saves changed settings after a delay. Keep power connected. Readback checks controller RAM.</small>`
}

function hardwareFields(state,profile) {
  const {config:c}=state
  const types=Object.fromEntries(profile.models.map((label,i)=>[i,label]).slice(1))
  return `${select('moduleCode',types,c.moduleCode,names.moduleCode)}
    <div class="setup-flags">${tick('third')}${tick('stereo')}${tick('fanEnabled')}</div>
    <small>${esc(c.amplifier)} · <span class="device-banks"></span>
      Module type leaves the amplifier unchanged. The mixer requires OEM, StereoDSP and a separate route.
      Mixer weights and routing stay unchanged.</small>
    <small>Writes the full hardware block to EEPROM. Amplifier, calibration and limiter data are preserved.
      Some changes take effect at DSP start-up.</small>`
}

export function deviceSetup(link,mod,section) {
  const {profile,hid,settings}=driverFor(mod.profile)
  const {controlReason,hardwareValues,powerValues,toCdb,hardwareProblem,controlProblem}=hid
  const {projectSetup,writeSettings}=settings
  const hardware=section==='hardware'
  if (!link?.state || controlReason(link.state,mod.system.serial)) return
  const values=state=>hardware?hardwareValues(state):powerValues(state.status)
  let base=structuredClone(link.state),previous,busy=false
  const form=modal(hardware?'Device hardware':'Device power & options',`
    <div class="device-target"></div>
    <fieldset class="setup-fields">
      ${hardware?hardwareFields(base,profile):powerFields(profile)}
      <div class="actions">
        ${btn('from-project','copy','Use project','secondary')}
        ${btn('from-previous','undo','Previous','secondary','hidden title="Preview the fields changed by the last write"')}
        <span class="spacer"></span>
        ${tool('backup','save','Download current system settings with device serial')}
        ${btn('reread','','Read again','secondary')}
      </div>
    </fieldset>
    <div class="preview" role="status"></div>`,async()=>{
    if (busy || link.stale) return false
    const patch=preview()
    if (!patch) return false
    await run(async()=>{
      const result=await writeSettings(link,section,patch,base,mod.system.serial)
      trackDevice('config_write',link.info)
      const old=values(base),read=values(link.state),keys=Object.keys(patch)
      previous=Object.fromEntries(keys.map(key=>[key,old[key]]))
      const confirmed=keys.map(key=>names[key]+' · '+display(profile,key,read[key])).join('\n')
      load(confirmed+'\n'+result)
    })
    return false
  },'Write & verify')
  const f=form.elements,fields=form.querySelector('fieldset'),submit=form.querySelector('.primary')
  const status=form.querySelector('[role=status]'),alert=form.querySelector('[role=alert]')
  const button=act=>form.querySelector('[data-act="'+act+'"]')
  form.querySelector('.actions [data-act=cancel]').textContent='Close'
  form.onkeydown=e=>{
    if (e.key==='Enter' && e.target.tagName!=='BUTTON') e.preventDefault()
    if (busy && e.key==='Escape') e.preventDefault()
  }

  function preview() {
    submit.disabled=true
    alert.textContent=''
    if (!link.state) {
      status.textContent=link.error||'Disconnected.'
      return
    }
    if (hardware) {
      const id=base.identity
      const banks=hid.muteChannels(id,f.third.checked).map(n=>'CH'+n)
      form.querySelector('.device-banks').textContent=banks.join(' + ')+'.'
    } else f.startupCdb.disabled=f.last.checked
    const before=values(base),patch={},diff=[]
    for (const [key,old] of Object.entries(before)) {
      const el=f[key]
      const v=key==='startupCdb'?(f.last.checked?null:el.validity.valid?toCdb(el.valueAsNumber):NaN):
        el.type==='checkbox'?el.checked:el.value===''?NaN:Number(el.value)
      if (v===old) continue
      patch[key]=v
      diff.push(`${names[key]} · ${display(profile,key,old)} → ${display(profile,key,v)}`)
    }
    const error=hardware?hardwareProblem(link.state,base,patch):controlProblem(link.state,base.status,patch)
    if (error) {
      status.textContent='Review the device settings.'
      alert.textContent=error
      return
    }
    if (patch.fanEnabled===false) alert.textContent='Check cooling before disabling the fan.'
    if (patch.softclip===false) alert.textContent='This disables soft clipping.'
    status.textContent=diff.join('\n')||'No changes to send.'
    if (!diff.length) return
    submit.disabled=busy
    return patch
  }

  function fill(settings) {
    for (const [key,value] of Object.entries(settings)) {
      if (key==='startupCdb') {
        f.last.checked=value===null
        f[key].value=value===null?'':(value/100).toFixed(2)
      } else if (typeof value==='boolean') f[key].checked=value
      else f[key].value=value
    }
    preview()
  }

  function load(message) {
    base=structuredClone(link.state)
    form.querySelector('.device-target').textContent=[mod.name,base.config.model,base.serial||'No serial'].join(' · ')
    button('from-previous').hidden=!previous
    fill(values(base))
    if (message) status.textContent=message
  }

  async function run(action) {
    busy=fields.disabled=submit.disabled=true
    for (const b of form.querySelectorAll('[data-act=cancel]')) b.disabled=true
    status.textContent='Checking the device…'
    try { await action() }
    catch (e) {
      status.textContent=link.state?'Read again to review the current settings.':'Reconnect before another change.'
      alert.textContent=link.error||e.message
    } finally {
      busy=false
      fields.disabled=!link.state
      for (const b of form.querySelectorAll('[data-act=cancel]')) b.disabled=false
    }
  }

  fields.oninput=preview
  button('reread').onclick=()=>run(async()=>{
    if (!await link.refresh(true)) throw new Error(link.error||'Device busy. Read again.')
    load()
  })
  button('from-project').onclick=()=>{
    try { fill({...values(base),...projectSetup(base,mod.system,hardware)}) }
    catch (e) { alert.textContent=e.message }
  }
  button('from-previous').onclick=()=>fill({...values(base),...previous})
  button('backup').onclick=()=>{
    const {serial,identity,config,status}=base
    download(profile.usb.name.toLowerCase()+'-system.json',JSON.stringify({serial,identity,config,power:powerValues(status)},null,2),'application/json')
  }
  load()
}
