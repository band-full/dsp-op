import { $, btn, esc, modal, notify, tool, download } from './ui.mjs'
import { HidSession, hidSupport, checkInterface } from './webhid.mjs'
import { matches } from './modules.mjs'
import { driverFor } from './drivers.mjs'
import { deviceSetup, deviceSummary } from './device-setup.mjs'
import * as monitor from './monitor.mjs'
import { assignDevice } from './module-dialogs.mjs'
import { comparisons, livePatch } from './sync.mjs'
import { markFields, syncDialog } from './sync-panel.mjs'

const online=m=>Boolean(m?.state)
const mode=link=>link.live?(link.stale?'Paused':'Live'):'Offline'

// Only resume the serials that were actually connected in the reloaded tab.
// Match the serial from the device readback within the requested profile.
export async function resumeDevices(hid,project,refs,create) {
  const wanted=project.modules.filter(m=>m.system.serial && matches(project,m.system.serial,m.profile).length===1 &&
    refs.some(r=>r.id===m.id && r.serial===m.system.serial))
  if (!wanted.length || !hid?.getDevices) return []
  const protocols=[...new Set(wanted.map(m=>driverFor(m.profile).hid))]
  const sessions=await Promise.all((await hid.getDevices()).map(async d=>{
    const protocol=protocols.find(driver=>{
      try { checkInterface(d,driver); return true } catch { return false }
    })
    if (!protocol) return null
    const link=create(protocol)
    return await link.connect(hid,d)?link:null
  }))
  const targets=sessions.map(link=>link?.state && wanted.find(m=>
    m.system.serial===link.state.serial && driverFor(m.profile).hid===link.protocol))
  const ready=[]
  for (const [i,link] of sessions.entries()) {
    if (!link?.state) continue
    const m=targets[i]
    if (m && targets.indexOf(m)===targets.lastIndexOf(m)) ready.push([m,link])
    else await link.close()
  }
  return ready
}

export function devices({editor,storage,snapshot,reset,selectModule,render,route}) {
  const links=new Map(),lastLogs=new Map(),dock=$('#dock'),screen=$('#monitor')
  let expanded=false,candidate,restoring
  const get=m=>links.get(m.id)
  const paired=()=>editor.current.modules.filter(m=>online(get(m)))
  const unverified=()=>[...links.values()].some(l=>l.unverified && !l.closed)
  const current=()=>get(snapshot().mod)

  function toolbar(page) {
    const {p,mi,mod,preset}=snapshot(),link=current()
    const connectTitle=esc('Connect '+driverFor(mod.profile).hid.name)
    return `<div class="devices">
      ${btn('device','usb','<span>Connect</span>','usb-button',`title="${connectTitle}" aria-label="${connectTitle}"`)}
      ${btn('panel','chip','Config',!expanded && page==='system'?'active':'',`data-page="system" aria-pressed="${!expanded && page==='system'}"`)}
      <div class="tabs">${p.modules.map((m,i)=>{
        const link=get(m),state=link?.state
        const title=[m.name,preset.banks[i].source,link?.info?.model,m.system.serial].filter(Boolean).join(' · ')
        return `<div class="module-tab${i===mi?' active':''}" data-module="${m.id}">
          ${btn('module','',`<span>${esc(m.name)}</span>`,'',
            `data-i="${i}" data-online="${!!state}" aria-pressed="${mi===i}" title="${esc(title)}"`)}
          ${state?tool('usb-disconnect','unplug','Disconnect '+[m.name,state.serial].filter(Boolean).join(' · ')):''}
        </div>`
      }).join('')}</div>
      ${tool('menu-module','down',mod.name+' · Module actions','aria-expanded="false"')}
      ${tool('add-module','plus','Add module')}
      <div class="dropdown module-items" hidden>
        <small>${esc(mod.name)}</small>
        ${btn('rename-module','edit','Rename')}
        ${btn('clone-module','copy','Duplicate')}
        ${btn('copy-module','swap','Copy settings from…','',p.modules.length===1?'disabled':'')}
        ${link?.state?btn('sync','compare','Compare & sync','',link.stale?'disabled':'')+btn('usb-disconnect','unplug','Disconnect'):''}
        ${lastLogs.has(mod.id)?btn('usb-log','save','Last session log','','data-previous'):''}
        ${btn('remove-module','trash','Remove module','danger',p.modules.length===1?'disabled':'')}
      </div>
    </div>`
  }
  function presetMarkers() {
    const modules=paired().filter(m=>!get(m).stale)
    for (const b of document.querySelectorAll('#bar [data-act=preset]')) {
      const active=modules.filter(m=>get(m).info.preset===+b.dataset.i+1)
      const title=editor.current.presets[b.dataset.i].name+(active.length?' · Device request · '+active.map(m=>m.name).join(', '):'')
      b.title=title
      b.setAttribute('aria-label','Preset '+(+b.dataset.i+1)+' · '+title)
      b.classList.toggle('requested',active.length>0)
      b.classList.toggle('here',active.includes(snapshot().mod))
    }
  }

  function summary() {
    const {mod}=snapshot(),link=current()
    if ($('#device-summary')) {
      const area=$('#device-summary')
      area.innerHTML=deviceSummary(link,mod)
      const serial=$('#config [name=serial]')
      serial.readOnly=!!link?.state
      serial.title=link?.state?'Disconnect to change this serial.':''
      if (!link) $('#config .commit .primary').textContent='Apply to project'
    }
    monitor.bindSettings(link)
    if (!link) markFields(mod)
  }

  function update(m,link) {
    const {stale}=link,driver=driverFor(m.profile)
    // Never record an agreement between an edit and an old USB snapshot.
    const rows=stale?[]:link.compare(m,link.state)
    const changes=rows.filter(r=>r.canRead)
    const conflict=changes.some(r=>r.kind==='conflict')
    if (link.live && !link.sending && changes.some(r=>driver.settings.liveKeys.includes(r.key) && r.kind!=='unset')) {
      link.live=false
      notify(m.name+' · Device settings differ. Live paused. Review Compare & Sync.',true)
    }
    const bar=dock.querySelector(`[data-module="${m.id}"]`)
    if (!bar) return
    const signal=bar.querySelector('.signal')
    const {text,warning}=monitor.signal(link.state)
    signal.textContent=stale?'Status stale · waiting for USB':text
    signal.classList.toggle('warning',stale || warning)
    const button=bar.querySelector('[data-act=sync]')
    button.disabled=stale
    button.textContent=stale?'Compare':rows.every(r=>r.kind==='unavailable')?'Read only':
      changes.length?changes.length+(conflict?' · Conflict':' · Review'):'Compare'
    button.classList.toggle('difference',changes.length>0)
    button.classList.toggle('danger',conflict)
    button.title=changes.length?'Compare & sync · System settings':'Compare system settings'
    const live=bar.querySelector('[data-act=live]')
    live.textContent=mode(link)
    live.disabled=!link.live && (stale || !!driver.hid.controlReason(link.state,m.system.serial))
    live.classList.toggle('accent',!!link.live)
    live.setAttribute('aria-pressed',String(!!link.live))
    const card=screen.querySelector(`[data-module="${m.id}"]`)
    if (card) {
      card.classList.toggle('stale',stale)
      monitor.refresh(card,link,m)
      card.querySelector('.usb-time').textContent=(stale?'Stale · ':'')+new Date(link.updated).toLocaleTimeString()
      link.syncControls?.()
    }
    const target=$(`#dialog[open] [data-target="${m.id}"]`)
    if (target) {
      target.classList.toggle('stale',stale)
      target.closest('form').querySelector('.primary').inert=stale
    }
    if (link===current()) {
      markFields(m,rows)
      monitor.updateSettings(m,link)
      for (const b of document.querySelectorAll('#device-summary .usb-setup button:not([data-act=monitor]),.module-items [data-act=sync]'))
        b.disabled=stale
      const apply=$('#device-summary') && $('#config .commit .primary')
      const label=link.live && !stale?'Apply · Live power':'Apply to project'
      if (apply && apply.textContent!==label) apply.textContent=label
    }
  }
  function refreshView() {
    const modules=paired()
    if (!modules.length) expanded=false
    dock.hidden=!modules.length
    screen.hidden=!expanded
    $('main').hidden=expanded
    dock.innerHTML=btn('monitor',expanded?'shrink':'level',expanded?'Editor':'Monitor',expanded?'subtle':'secondary')+
      modules.map(m=>{
        const link=get(m)
        return `<div data-module="${m.id}">
          ${btn('monitor','',`<span>${esc(m.name)}</span><small class="signal" title="${esc(monitor.signalTitle)}"></small>`)}
          ${btn('sync','','Compare')}
          ${btn('live','',mode(link),'','title="Live power settings for this module"')}
        </div>`
      }).join('')
    screen.innerHTML=expanded?modules.map(m=>
      `<article class="panel" data-module="${m.id}">${monitor.devicePanel(m,get(m),snapshot().pi+1)}</article>`).join(''):''
    summary()
    for (const m of modules) {
      const link=get(m)
      const card=screen.querySelector(`[data-module="${m.id}"]`)
      link.syncControls=card && monitor.bindControls(link,m,card,snapshot().pi+1)
      update(m,link)
    }
    presetMarkers()
  }

  function changed(id,link,kind) {
    if (links.get(id)!==link) return
    const m=editor.current.modules.find(m=>m.id===id)
    if (!m) return
    if (kind==='close') {
      lastLogs.set(id,link.diagnostics())
      links.delete(id)
      if (link.error) notify(m.name+' · '+link.error,true)
      if ($('#dialog[open] [data-target="'+id+'"]')) $('#dialog').close()
      refreshView()
      route()
    } else if (kind==='snapshot') {
      refreshView()
      route()
    } else {
      update(m,link)
      presetMarkers()
    }
  }
  function reconcile() {
    for (const [id,link] of links) {
      const m=editor.current.modules.find(m=>m.id===id)
      if (m && driverFor(m.profile).hid===link.protocol && m.system.serial===link.reference) continue
      links.delete(id)
      void link.close()
    }
  }
  function close(event) {
    restoring=null
    if (event?.type==='pagehide' && candidate) void candidate.close()
    if (unverified()) notify('USB write unverified. Reconnect and check the device.',true)
    const active=[...links.values()]
    links.clear()
    lastLogs.clear()
    expanded=false
    for (const link of active) void link.close()
  }
  function compare(i,link) {
    syncDialog(editor,i,link,render)
    target(link)
  }
  function target(link) {
    const label=$('#dialog .device-target')
    if (label) label.dataset.target=link.moduleId
  }
  function bind(mod,link) {
    link.moduleId=mod.id
    link.reference=mod.system.serial
    link.compare=comparisons(mod,link.state)
    links.set(mod.id,link)
  }
  function connections() {
    return paired().filter(m=>m.system.serial && get(m).state.serial===m.system.serial && !get(m).unverified)
      .map(m=>({id:m.id,serial:m.system.serial}))
  }
  async function reconnect(refs) {
    if (!Array.isArray(refs) || hidSupport()) return
    const project=editor.current
    restoring=project
    try {
      const ready=await resumeDevices(navigator.hid,project,refs,hid=>{
        const link=new HidSession(hid,kind=>changed(link.moduleId,link,kind))
        return link
      })
      if (restoring!==project || project!==editor.current) {
        for (const [,link] of ready) void link.close()
        return
      }
      for (const [m,link] of ready) bind(m,link)
      refreshView()
      route()
      if (ready.length<refs.length) notify('Use Connect to reconnect the missing device.',true)
    } catch (e) { notify('USB reconnect failed. Use Connect. '+e.message,true) }
    finally { restoring=null }
  }
  async function connect() {
    const reason=hidSupport()
    if (reason) return notify(reason,true)
    if (restoring) return notify('Restoring USB connections…')
    if (candidate) return
    const hid=driverFor(snapshot().mod.profile).hid
    const link=new HidSession(hid,kind=>{
      if (kind==='opening' && link===candidate) {
        const form=modal('Connect '+hid.name,'<p>Reading identity, configuration and status…</p>',()=>false,'Connect',discard)
        form.querySelector('.primary').hidden=true
      }
      if (kind==='close' && link===candidate) {
        candidate=null
        if (link.device) $('#dialog').close()
        if (link.error) notify(link.error,true)
      }
      changed(link.moduleId,link,kind)
    })
    candidate=link
    const discard=()=>{
      if (candidate!==link) return
      candidate=null
      void link.close()
    }
    const attach=i=>{
      const mod=editor.current.modules[i]
      if (driverFor(mod.profile).hid!==link.protocol) throw new Error('Select a module with a matching device profile.')
      if (get(mod)) throw new Error('Already connected. Disconnect this module first.')
      candidate=null
      bind(mod,link)
      selectModule(i)
      if (link.compare(mod,link.state).some(r=>r.canRead)) compare(i,link)
      else {
        $('#dialog').close()
        notify(mod.name+' · '+link.info.model+' connected · '+(hid.controlReason(link.state)||'System settings read'))
      }
    }
    const connected=await link.connect(navigator.hid)
    if (candidate!==link) return
    if (!connected) {
      discard()
      const help=navigator.userAgentData?.platform==='Android'
        ?'Search Android settings for “HID” and check Chrome’s access. Then check HID devices in Chrome site settings.'
        :'Check HID access in site settings.'
      return notify('No device selected. No picker? '+help,false,8000)
    }
    assignDevice(link,{editor,storage,mi:snapshot().mi,reset,attach,discard,online:m=>online(get(m))})
  }

  function toggleLive(m,link) {
    const driver=driverFor(m.profile)
    if (link.live) { link.live=false; update(m,link); return }
    modal('Live power settings',`<p class="device-target">${esc(m.name)} · ${esc(link.state.serial||link.info.model)}</p>
      <p>Applying power edits in Config writes and verifies them on this device. These settings may persist. Hardware, softclip, presets, undo and copies stay manual.</p>
      <p>External changes pause Live. No settings are sent when enabling this mode.</p>`,()=>{
        if (!link.state || link.stale) throw new Error('Wait for a fresh device status first.')
        if (link.compare(m,link.state).some(r=>driver.settings.liveKeys.includes(r.key) && r.canRead && r.kind!=='unset'))
          throw new Error('Resolve differences in Compare & Sync first.')
        link.live=true
        update(m,link)
      },'Enable Live')
    target(link)
  }
  function applyConfig(before,after) {
    const link=get(before)
    if (!link?.state || link.stale || !link.live) return
    try {
      const patch=livePatch(before,after,link.state)
      if (!Object.keys(patch).length) return
      link.sending=true
      driverFor(before.profile).settings.writeSettings(link,'power',patch,link.state,before.system.serial).then(result=>{
        notify(after.name+' · '+result)
      }).catch(e=>{
        link.live=false
        notify('Live paused. '+e.message,true)
      }).finally(()=>{
        link.sending=false
        const mod=editor.current.modules.find(m=>m.id===before.id)
        if (mod && link.state) update(mod,link)
      })
    } catch (e) {
      link.live=false
      notify(e.message,true)
    }
  }
  function action(act,b) {
    const {p,mi}=snapshot(),id=b.closest('[data-module]')?.dataset.module
    const i=id?p.modules.findIndex(m=>m.id===id):mi
    const m=p.modules[i],link=m && get(m)
    switch (act) {
      case 'device': void connect(); break
      case 'monitor': expanded=!expanded; refreshView(); route(); break
      case 'live': toggleLive(m,link); break
      case 'sync': compare(i,link); break
      case 'usb-setup':
        deviceSetup(link,m,b.dataset.section)
        target(link)
        break
      case 'usb-disconnect': void link?.close(); break
      case 'usb-refresh': void link?.refresh(true); break
      case 'usb-log': {
        const log=b.hasAttribute('data-previous')?lastLogs.get(m.id):link?.diagnostics()
        if (log) download(log.profile+'-hid.json',JSON.stringify(log,null,2),'application/json')
        break
      }
    }
  }
  setInterval(()=>{
    if (!document.hidden) for (const link of links.values()) void link.poll()
  },500)
  return {toolbar,action,refreshView,close,reconcile,unverified,presetMarkers,applyConfig,connections,reconnect,
    editorView:()=>{ expanded=false }}
}
