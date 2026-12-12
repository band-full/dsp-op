import { $, btn, esc, modal, options, notify } from './ui.mjs'
import { check } from './project.mjs'
import { syncPlan } from './sync.mjs'
import { driverFor, profileFor } from './drivers.mjs'
import { display, names } from './device-setup.mjs'

const groups={hardware:'Hardware · EEPROM',power:'Power & softclip',profile:'Module profile & limiter · to project only'}
const labels={...names,outputs:'Outputs',oem:'OEM module',native:'Module family',amp:'Amplifier',bridged:'Bridge (BTL)',
  limiter1:'CH1 limiter',limiter2:'CH2 limiter',limiter3:'CH3 limiter'}
const inputName={startupCdb:'startup',outputs:'channels'}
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
    const text='USB · '+displayValue(profile,row.key,row.remote)
    note.className='device-value'
    if (note.textContent!==text) note.textContent=text
    if (!note.isConnected) label.append(note)
    leftover.delete(note)
  }
  for (const note of leftover) note.remove()
}

function comparisonRow(row,profile) {
  const value=v=>esc(displayValue(profile,row.key,v))
  const {key,kind,old,canRead,canWrite,local,remote}=row
  const choices={skip:'Skip',...(canRead?{read:'← To project'}:{}),...(canWrite?{write:'To device →'}:{})}
  return `<div class="sync-row ${kind}">
    <div>${labels[key]}${canRead?`<small>${states[kind]}${kind==='conflict'?' · was '+value(old):''}</small>`:''}</div>
    <span>${value(local)}</span><span>${value(remote)}</span>
    ${canRead?`<label><select aria-label="${labels[key]}" name="${key}" title="${esc(row.blocked||'Choose direction')}">
      ${options(choices,'skip')}</select></label>`:'<small>'+states[kind]+'</small>'}
  </div>`
}

export function syncDialog(editor,i,link,render) {
  const project=editor.current,mod=project.modules[i],reference=mod.system.serial
  if (!link?.state) return
  const {profile,hid,settings}=driverFor(mod.profile)
  const {deviceValues}=settings
  let base,rows,busy=false
  const form=modal('Compare & sync',`
    <div class="device-target">${esc(mod.name)} · ${esc(link.info.model)} · ${esc(link.state.serial||'No serial')}</div>
    <fieldset class="sync-fields">
      <div class="setup-flags">
        ${btn('read','','← To project','secondary')}
        ${btn('write','','Power to device →','secondary')}
        ${btn('skip','','Skip all','secondary')}
        <span class="spacer"></span>${btn('reread','reset','Read again','secondary')}
      </div>
      <div class="sync-grid"></div>
      <label class="choice matches"><input type="checkbox"><span></span></label>
      <small>Bulk actions skip conflicts. Choose hardware writes individually. Only system settings are compared. EQ and DSP banks stay in the project.</small>
    </fieldset>
    <div class="sync-status" role="status"></div>`,async()=>{
      if (busy || link.stale) return false
      const choices=selection(),plan=syncPlan(project,i,base,choices)
      const sent=[]
      await run(async()=>{
        check(project===editor.current,'Project changed. Reopen the comparison.')
        check(await link.refresh(true),'Device busy. Read again.')
        const current=deviceValues(link.state),previous=deviceValues(base)
        const keys=new Set([...settings.guardKeys,...Object.keys(choices).filter(k=>choices[k]!=='skip')])
        for (const k of keys)
          check(current[k]===previous[k],labels[k]+' changed on the device. Read again and review.')
        if (plan.writeCount) await settings.write(link,plan,base,reference,sent)
        if (plan.imports.length) {
          const values=deviceValues(link.state)
          check(plan.imports.every(k=>values[k]===previous[k]),'Device changed. Project update cancelled.')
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
      status.textContent=submit.disabled?hid.controlReason(base,reference)||(rows.some(r=>r.canRead)?'Choose which settings to transfer.':'System settings match.'):
        [plan.imports.length+' to project · '+n+' to device',...plan.warnings].join('\n')
      submit.textContent=n?'Write & verify':'Apply to project'
    } catch (e) {
      status.textContent=''
      alert.textContent=e.message
    }
  }
  function load() {
    base=structuredClone(link.state)
    rows=link.compare(mod,base)
    const equal=rows.filter(r=>r.kind==='equal').length
    const toggle=form.querySelector('.matches')
    toggle.hidden=!equal || equal===rows.length
    toggle.querySelector('input').checked=equal===rows.length
    toggle.querySelector('span').textContent='Show matching settings ('+equal+')'
    const group=(id,title)=>`<section><h3>${title}</h3>`+rows.filter(r=>r.group===id).map(row=>comparisonRow(row,profile)).join('')+'</section>'
    form.querySelector('.sync-grid').innerHTML=`
      <div class="sync-row labels"><span>Setting</span><span>Project</span><span>Device</span><span>Action</span></div>
      ${Object.entries(groups).map(([id,title])=>group(id,title)).join('')}`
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
  for (const act of ['read','write','skip']) button(act).onclick=()=>{
    for (const r of rows) if (r.canRead) {
      form.elements[r.key].value=act==='skip' || r.kind==='conflict' ||
        (act==='write' && (!r.canWrite || !r.bulkWrite))?'skip':act
    }
    preview()
  }
  button('reread').onclick=()=>run(async()=>{
    check(await link.refresh(true),'Device busy. Read again.')
    load()
  })
  fieldset.oninput=preview
  load()
}
