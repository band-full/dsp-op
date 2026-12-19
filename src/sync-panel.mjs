import { $, btn, esc, modal, options, notify, tool, download } from './ui.mjs'
import { check } from './project.mjs'
import { syncPlan, transferSelection } from './sync.mjs'
import { driverFor, profileFor } from './drivers.mjs'
import { display, names } from './device-setup.mjs'

const groups={hardware:'Hardware · EEPROM',power:'Power & softclip',dac:'DAC',profile:'Module identity · to project only',limiter:'Limiter · EEPROM',routing:'Routing'}
const labels={...names,outputs:'Outputs',oem:'OEM module',native:'Module family',amp:'Amplifier',bridged:'Bridge (BTL)',
  limiter1:'CH1 limiter',limiter2:'CH2 limiter',limiter3:'CH3 limiter'}
const inputName={startupCdb:'startup',outputs:'channels',route:'source'}
function displayValue(profile,k,v) {
  if (v===undefined) return 'Unspecified'
  if (k==='outputs') return [...v].map(c=>'CH'+c).join(' + ')
  if (k==='native') return profile.families[v]
  if (k==='amp') return profile.limiter.amps[v]
  if (k.startsWith('limiter')) {
    const [ohms,watts,t,a,r]=JSON.parse(v)
    const time=(key,c)=>{
      const ms=driverFor(profile.id).dsp.limiter.ms(key,c)
      return c.toFixed(8)+(ms==null?'':' · '+ms.toFixed(3)+' ms')
    }
    return [ohms+' Ω'+(watts==null?'':' · '+watts+' W'),'T '+t.toFixed(8),
      'A '+time('attack',a),'R '+time('release',r)].join('\n')
  }
  return display(profile,k,v)
}

const states={equal:'Match',project:'Project edit',device:'Device edit',different:'Different',conflict:'Conflict',
  unset:'Unspecified',unavailable:'Unavailable'}
export function markFields(mod,rows=[]) {
  const profile=profileFor(mod)
  const form=$('#config')
  if (!form) return
  const leftover=new Set(form.querySelectorAll('.device-value'))
  for (const row of rows) {
    const field=form.elements[inputName[row.key]??row.key]
    if (!field || !row.canRead) continue
    const label=field.closest('label')
    const note=label.querySelector('.device-value')??document.createElement('small')
    const text='USB · '+(row.format?row.format(row.remote):displayValue(profile,row.key,row.remote))
    note.className='device-value'
    if (note.textContent!==text) note.textContent=text
    if (!note.isConnected) label.append(note)
    leftover.delete(note)
  }
  for (const note of leftover) note.remove()
}

function comparisonRow(row,profile) {
  const label=esc(row.label??labels[row.key])
  const value=(v,text)=>esc(v===undefined?'Unspecified':text??(row.format?row.format(v):row.label?v:displayValue(profile,row.key,v)))
  const {key,kind,old,canRead,canWrite,local,remote}=row
  const choices={skip:'Skip',...(canRead?{read:'← To project'}:{}),...(canWrite?{write:'To device →'}:{})}
  const action=canRead || canWrite
  return `<div class="sync-row ${kind}">
    <div>${label}${action?`<small>${states[kind]}${kind==='conflict' && !row.bank?' · was '+value(old):''}</small>`:''}</div>
    <span title="${esc(local??'')}">${value(local,row.localText)}</span><span title="${esc(remote??'')}">${value(remote,row.remoteText)}</span>
    ${action?`<label><select aria-label="${row.pi===undefined?'':'P'+(row.pi+1)+' '}${label}" name="${key}" title="${esc(row.blocked||'Choose direction')}">
      ${options(choices,'skip')}</select></label>`:'<small>'+states[kind]+'</small>'}
  </div>`
}

export function syncDialog(editor,i,link,render,fresh=false) {
  const project=editor.current,mod=project.modules[i],reference=mod.system.serial
  if (!link?.state) return
  const {profile,hid}=driverFor(mod.profile)
  let base,rows,busy=false
  const form=modal('Compare & sync',`
    <div class="device-target">${esc(mod.name)} · ${esc(link.info.model)} · ${esc(link.state.serial||'No serial')}</div>
    <fieldset class="sync-fields">
      <div class="setup-flags">
        ${btn('read','','← To project','secondary')}
        ${btn('write','','To device →','secondary')}
        ${btn('skip','','Skip all','secondary')}
        <span class="spacer"></span>${tool('backup','save','Download device settings and all read banks, including serial')}
        ${btn('reread','reset','Read again','secondary')}
      </div>
      <div class="sync-grid"></div>
      <label class="choice matches"><input type="checkbox"><span></span></label>
      <small>Bulk actions skip conflicts. Choose hardware and limiter writes individually. Biquads are compared at device precision.</small>
    </fieldset>
    <div class="sync-status" role="status"></div>`,async()=>{
      if (busy || link.stale) return false
      const choices=selection()
      const sent=[]
      await run(async()=>{
        check(project===editor.current,'Project changed. Reopen the comparison.')
        const plan=await transferSelection(link,project,i,base,choices,sent)
        if (plan.imports.length) {
          check(project===editor.current,'Project changed. Review before importing.')
          editor.commitPreview(plan.next)
          sent.push('Updated '+plan.imports.length+' project setting(s).')
          render()
        }
        $('#dialog').close()
      },sent)
      return false
    },'Apply selection')
  const fieldset=form.querySelector('fieldset'),submit=form.querySelector('.primary')
  const alert=form.querySelector('[role=alert]'),status=form.querySelector('[role=status]')
  const buttons=[...form.querySelectorAll('[data-act=cancel]')]
  buttons.at(-1).textContent='Close'
  const selection=()=>Object.fromEntries(new FormData(form))
  const button=act=>form.querySelector('[data-act="'+act+'"]')
  function preview() {
    alert.textContent=''
    submit.disabled=true
    const choices=selection()
    try {
      const plan=syncPlan(project,i,base,choices)
      const n=plan.writeCount
      submit.disabled=!n && !plan.imports.length
      status.textContent=submit.disabled?hid.controlReason(base,reference)||(rows.some(r=>r.canRead || r.canWrite)?'Choose which settings to transfer.':'Settings match.'):
        [plan.imports.length+' to project · '+n+' to device',...plan.warnings].join('\n')
      submit.textContent=n?'Write & verify':'Apply to project'
    } catch (e) {
      status.textContent=''
      alert.textContent=e.message
    }
  }
  function load() {
    base=structuredClone(link.state)
    rows=link.compare(mod,base,project)
    const equal=rows.filter(r=>r.kind==='equal').length
    const toggle=form.querySelector('.matches')
    toggle.hidden=!equal
    toggle.querySelector('input').checked=false
    toggle.querySelector('span').textContent='Show matching settings ('+equal+')'
    const group=(id,title)=>{
      const fields=rows.filter(r=>r.group===id)
      if (!fields.length) return ''
      const preset=/^p\d+$/.test(id)
      const actions=preset?`<span>${btn('read','','← To project','subtle')}${btn('write','','To device →','subtle')}</span>`:''
      return `<section data-group="${id}"><h3>${esc(title)}${actions}</h3>`+fields.map(row=>comparisonRow(row,profile)).join('')+'</section>'
    }
    form.querySelector('.sync-grid').innerHTML=`
      <div class="sync-row labels"><span>Setting</span><span>Project</span><span>Device</span><span>Action</span></div>
      ${Object.entries(groups).map(([id,title])=>group(id,title)).join('')}
      ${project.presets.map((pr,pi)=>group('p'+(pi+1),'P'+(pi+1)+' · '+pr.name)).join('')}`
    preview()
  }
  async function run(fn,sent=[]) {
    busy=fieldset.disabled=submit.disabled=true
    for (const b of buttons) b.disabled=true
    alert.textContent=''
    status.textContent='Checking the device…'
    try {
      await fn()
      if (sent.length) notify(sent.join(' '))
    } catch (e) {
      status.textContent=sent.join('\n')
      alert.textContent=(link.error||e.message)+(link.state?' Review the device before proceeding.':'')
      if (!link.state) notify([status.textContent,alert.textContent].join(' '),true)
    } finally {
      busy=false
      fieldset.disabled=!link.state
      for (const b of buttons) b.disabled=false
    }
  }
  form.onkeydown=e=>{
    if ((busy && e.key==='Escape') || (e.key==='Enter' && e.target.tagName!=='BUTTON')) e.preventDefault()
  }
  fieldset.onclick=e=>{
    const button=e.target.closest('button'),act=button?.dataset.act
    if (!['read','write','skip'].includes(act)) return
    const group=button.closest('section')?.dataset.group
    for (const r of rows) if ((!group || r.group===group) && (r.canRead || r.canWrite)) {
      const allow=act==='read'?r.canRead:act==='write' && r.canWrite && r.bulkWrite
      form.elements[r.key].value=allow && r.kind!=='conflict'?act:'skip'
    }
    preview()
  }
  const refresh=()=>run(async()=>{
    await link.polling
    check(await link.refresh(true),'Device busy. Read again.')
    load()
  })
  button('reread').onclick=refresh
  button('backup').onclick=()=>download(mod.name+'-device.json',JSON.stringify(base,
    (_,v)=>v instanceof Uint8Array?Array.from(v):v),'application/json')
  fieldset.oninput=preview
  if (fresh) load()
  else void refresh()
}
