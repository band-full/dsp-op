import { $, btn, esc, modal, notify, tool, download } from './ui.mjs'
import { HidSession, hidSupport, checkInterface } from './webhid.mjs'
import { track, trackDevice, trackConnection } from './analytics.mjs'
import { matches } from './modules.mjs'
import { driverFor } from './drivers.mjs'
import { deviceSetup, deviceSummary } from './device-setup.mjs'
import * as monitor from './monitor.mjs'
import { assignDevice } from './module-dialogs.mjs'
import { comparisons, pendingRows, transferSelection } from './sync.mjs'
import { markFields, syncDialog } from './sync-panel.mjs'

const online=m=>Boolean(m?.state)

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
    if (m && targets.indexOf(m)===targets.lastIndexOf(m) && await link.refresh(true,true)) ready.push([m,link])
    else await link.close()
  }
  return ready
}

export function devices({editor,storage,snapshot,reset,selectModule,render,route}) {
  const links=new Map(),lastLogs=new Map(),dock=$('#dock'),screen=$('#monitor')
  let expanded=false,candidate,restoring,preview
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
    }
    monitor.bindSettings(link,mod)
    if (!link) markFields(mod)
  }

  function update(m,link) {
    const {stale}=link
    const project=editor.current
    const rows=stale?[]:link.compare(m,link.state,project)
    const pending=pendingRows(rows)
    const changes=rows.filter(r=>(r.canRead || r.canWrite) && !pending.includes(r))
    const conflict=changes.some(r=>r.kind==='conflict')
    link.rows=rows
    const bar=dock.querySelector(`[data-module="${m.id}"]`)
    if (!bar) return
    const signal=bar.querySelector('.signal')
    const {text,warning}=monitor.signal(link.state)
    signal.textContent=stale?'Status stale · waiting for USB':text
    signal.classList.toggle('warning',stale || warning)
    const button=bar.querySelector('[data-act=sync]')
    button.disabled=stale || !!link.sending
    button.textContent=stale?'Compare':rows.every(r=>r.kind==='unavailable')?'Read only':
      changes.length?changes.length+(conflict?' · Conflict':' · Review'):'Compare'
    button.classList.toggle('difference',changes.length>0)
    button.classList.toggle('danger',conflict)
    button.title='Compare & sync · All settings and presets'
    const send=bar.querySelector('[data-act=send-edits]')
    const draft=preview && preview!==project && preview.modules.find(other=>other.id===m.id)
    const edits=draft && !stale?pendingRows(link.compare(draft,link.state,preview,false)):pending
    const applying=link.sending==='apply'
    send.hidden=!edits.length && !applying
    send.disabled=!!link.sending || stale
    send.textContent=applying?'Applying…':'Apply ('+edits.length+')'
    send.title='Write and verify '+m.name+' edits · '+edits.map(r=>(r.pi===undefined?'':'P'+(r.pi+1)+' ')+(r.label??r.key)).join(', ')
    link.syncVolume?.()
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
    }
  }
  function refreshView() {
    const modules=paired()
    if (!modules.length) expanded=false
    dock.hidden=!modules.length
    screen.hidden=!expanded
    $('main').hidden=expanded
    dock.innerHTML=btn('monitor',expanded?'shrink':'level',expanded?'Editor':'Monitor',expanded?'subtle':'secondary')+
      modules.map(m=>`<div data-module="${m.id}">
          ${btn('monitor','',`<span>${esc(m.name)}</span><small class="signal" title="${esc(monitor.signalTitle)}"></small>`)}
          ${btn('sync','','Compare')}
          ${btn('send-edits','','Apply','primary')}
        </div>`).join('')
    screen.innerHTML=expanded?modules.map(m=>
      `<article class="panel" data-module="${m.id}">${monitor.devicePanel(m,get(m),snapshot().pi+1)}</article>`).join(''):''
    summary()
    for (const m of modules) {
      const link=get(m)
      const card=screen.querySelector(`[data-module="${m.id}"]`)
      const root=card ?? (link===current()?$('#inspector'):null)
      link.syncVolume=root && monitor.bindVolume(link,m,root,(value,base)=>setVolume(link,m,value,base))
      link.syncControls=card && monitor.bindControls(link,m,card,snapshot().pi+1)
      update(m,link)
    }
    presetMarkers()
  }

  function changed(id,link,kind,detail) {
    if ((kind==='close' || kind==='stale') && detail) track('webhid_error',{hid_failure:detail})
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
      if (detail==='read') trackDevice('config_read',link.info)
      refreshView()
      route()
    } else {
      update(m,link)
      presetMarkers()
    }
  }
  function reconcile() {
    preview=null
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
  function compare(i,link,fresh=false) {
    if (!link?.state || link.sending) return
    syncDialog(editor,i,link,render,fresh)
    target(link)
  }
  function target(link) {
    const label=$('#dialog .device-target')
    if (label) label.dataset.target=link.moduleId
  }
  function bind(mod,link,method) {
    link.moduleId=mod.id
    link.reference=mod.system.serial
    link.compare=comparisons(mod,link.state)
    links.set(mod.id,link)
    trackConnection(method,'success',link.info)
    trackDevice('config_read',link.info)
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
        const link=new HidSession(hid,(kind,detail)=>changed(link.moduleId,link,kind,detail))
        return link
      })
      if (restoring!==project || project!==editor.current) {
        for (const [,link] of ready) void link.close()
        return
      }
      for (const [m,link] of ready) bind(m,link,'reconnect')
      refreshView()
      route()
      if (ready.length<refs.length) {
        for (let i=ready.length;i<refs.length;i++) trackConnection('reconnect','missing')
        notify('Use Connect to reconnect the missing device.',true)
      }
    } catch (e) {
      track('webhid_error',{hid_failure:'reconnect'})
      trackConnection('reconnect','failed')
      notify('USB reconnect failed. Use Connect. '+e.message,true)
    } finally { restoring=null }
  }
  async function connect() {
    const reason=hidSupport()
    if (reason) {
      track('webhid_error',{hid_failure:'unsupported'})
      trackConnection('manual','unsupported')
      return notify(reason,true)
    }
    if (restoring) return notify('Restoring USB connections…')
    if (candidate) return
    const hid=driverFor(snapshot().mod.profile).hid
    const link=new HidSession(hid,(kind,detail)=>{
      if (kind==='opening' && link===candidate) {
        const form=modal('Connect '+hid.name,'<p>Reading identity, configuration and presets…</p>',()=>false,'Connect',discard)
        form.querySelector('.primary').hidden=true
      }
      if (kind==='close' && link===candidate) {
        trackConnection('manual',link.error?'failed':'cancelled')
        candidate=null
        if (link.device) $('#dialog').close()
        if (link.error) notify(link.error,true)
      }
      changed(link.moduleId,link,kind,detail)
    })
    candidate=link
    const discard=()=>{
      if (candidate!==link) return
      candidate=null
      trackConnection('manual',link.device?'cancelled':'no_selection',link.info)
      void link.close()
    }
    const attach=i=>{
      const mod=editor.current.modules[i]
      if (driverFor(mod.profile).hid!==link.protocol) throw new Error('Select a module with a matching device profile.')
      if (get(mod)) throw new Error('Already connected. Disconnect this module first.')
      candidate=null
      bind(mod,link,'manual')
      selectModule(i)
      if (link.compare(mod,link.state,editor.current).some(r=>r.canRead || r.canWrite)) compare(i,link,true)
      else {
        $('#dialog').close()
        notify(mod.name+' · '+link.info.model+' connected · '+(hid.controlReason(link.state)||'Settings read'))
      }
    }
    const connected=await link.connect(navigator.hid,undefined,{banks:true})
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

  async function send(link,mod,kind,write) {
    if (!link?.state || link.stale || link.sending) return
    link.sending=kind
    update(mod,link)
    const sent=[]
    try {
      await link.polling
      if (link.stale || link.closed) return
      await write(sent)
      if (sent.length) notify(mod.name+' · '+sent.join(' '))
    } catch (e) {
      notify(mod.name+' · '+[...sent,e.message].join(' '),true)
    } finally {
      link.sending=false
      const m=editor.current.modules.find(m=>get(m)===link)
      if (m && link.state) update(m,link)
    }
  }
  function setVolume(link,mod,value,base) {
    // Keep only the latest slider position while the previous write is verified.
    if (link.sending==='volume') {
      link.volumeTarget=value
      link.syncVolume()
      return
    }
    if (link.protocol.toCdb(base.volume)===value) return
    link.volumeTarget=value
    void send(link,mod,'volume',async()=>{
      let target
      do {
        target=link.volumeTarget
        await link.apply({volumeCdb:target},base,mod.system.serial)
        if (link.closed || link.stale) return
        base=link.state.status
      } while (target!==link.volumeTarget)
    })
  }
  function applyEdits(link,project,i) {
    const rows=pendingRows(link.rows)
    if (!rows.length) return
    const mod=project.modules[i],base=structuredClone(link.state)
    const choices=Object.fromEntries(rows.map(r=>[r.key,'write']))
    return send(link,mod,'apply',async sent=>{
      await transferSelection(link,project,i,base,choices,sent)
      // Record the exact revision sent even if another edit landed during I/O.
      link.compare(mod,link.state,project)
    })
  }
  function edited(next) {
    preview=next
    for (const m of paired()) update(m,get(m))
  }
  function action(act,b) {
    const {p,mi}=snapshot(),id=b.closest('[data-module]')?.dataset.module
    const i=id?p.modules.findIndex(m=>m.id===id):mi
    const m=p.modules[i],link=m && get(m)
    switch (act) {
      case 'device': void connect(); break
      case 'monitor': expanded=!expanded; refreshView(); route(); break
      case 'mute': {
        const key=b.name || 'mute',status=link.state.status
        const muted=link.protocol.controlValues(status)[key]
        void send(link,m,'mute',()=>link.apply({[key]:!muted},status,m.system.serial))
        break
      }
      case 'sync': compare(i,link); break
      case 'send-edits': void applyEdits(link,p,i); break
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
    if (!document.hidden) for (const link of links.values()) if (!link.sending && !link.busy) link.polling=link.poll()
  },500)
  return {toolbar,action,refreshView,close,reconcile,unverified,presetMarkers,edited,connections,reconnect,
    editorView:()=>{ expanded=false }}
}
