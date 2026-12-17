import { slots, sections, types, hasGain, isLR4, insert, assignSlots, sectionLimit } from './dsp.mjs'
import { driverFor } from './drivers.mjs'
import { check, group, newFilter, newBiquad, changeType, setValue, unlink } from './project.mjs'
import { activeNames, outputName } from './routing.mjs'
import { $, esc, btn, tool, icon } from './ui.mjs'

export const units={frequency:'Hz',gain:'dB',trim:'dB',delay:'ms',q:''}
const blank=(n,limit)=>({type:'PK',frequency:Math.round(25*640**((n-1)/(limit-1))),gain:0,q:1})
const linked=(pr,id)=>pr.links.some(l=>l.ids.includes(id))

export function editSlot({path,preset,ci,profile},number,field,value) {
  const limit=sectionLimit(profile,ci)
  const f=slots(path.filters,limit)[number-1]
  check(!f?.xo,'Edit fixed sections in Crossover.')
  if (field==='type' && value==='unity') {
    if (!f) return
    assignSlots(path.filters,limit)
    unlink(preset,[f.id])
    path.filters=path.filters.filter(other=>other!==f)
    return
  }
  const created=!f
  const filter=f??insert(path,newFilter(field==='type'?value:'PK',blank(number,limit).frequency),limit,number)
  if (field==='type') {
    if (!created) changeType(preset,filter.id,value,profile)
    if (created && value!=='BQ' && !hasGain(value)) filter.q=Math.SQRT1_2
  } else setValue(preset,filter.id,field,value)
  return filter
}

// Only the explicitly selected filter may be replaced. A manual LR4 owns two slots.
export function setBiquads(ctx, number, rows) {
  const limit=sectionLimit(ctx.profile,ctx.ci), layout=slots(ctx.path.filters,limit)
  const old=layout[number-1]
  check(!old?.xo && (!old || layout.indexOf(old)===number-1),'Choose an editable section.')
  check(rows.length && number+rows.length-1<=limit,`The bank ends at section ${limit}.`)
  for (let i=1;i<rows.length;i++) {
    const other=layout[number-1+i]
    check(!other || other===old,`Section ${number+i} is occupied. Choose consecutive free sections.`)
  }
  const first=editSlot(ctx,number,'type','BQ')
  first.coefficients=rows[0].slice()
  for (let i=1;i<rows.length;i++) {
    const f=newBiquad(rows[i])
    if (layout[number-1+i]===first) f.enabled=first.enabled
    insert(ctx.path,f,limit,number+i)
  }
}

export function formatted(n,key,params) {
  if (params?.[key]) {
    const [min,max]=params[key]
    if (n<min || n>max) return String(n)
    const scale=10**params.digits
    return (Math.round(n*scale)/scale).toFixed(params.digits)
  }
  const digits=key==='frequency'?0:key==='delay'||key==='q'?2:1
  return Number(n.toFixed(digits))===n?n.toFixed(digits):String(Number(n.toFixed(4)) || n)
}

function numeric(preset,item,key,caption,extra='',params) {
  const value=formatted(item[key],key,params)
  if (params?.[key]) {
    const [min,max]=params[key]
    extra+=` min="${min}" max="${max}" title="${params.editor} · ${min} to ${max} · ${params.digits} decimal places"`
  }
  const joined=group(preset,item.id,key).length>1
  return `<span class="number ${joined?'linked':''}">
    <input type="number" step="any" inputmode="decimal" aria-label="${esc(caption)}" value="${value}"
      data-key="${key}" ${extra}></span>`
}
const typeLabel=f=>icon(f?.type??'unity',18)+'<span>'+(f?types[f.type]:'Unity')+'</span>'+icon('down',12)

export function filterTable({preset,path,ci,mod,profile},selected,files) {
  const limit=sectionLimit(profile,ci),layout=slots(path.filters,limit)
  const params=ci?null:profile.commonParams
  const rows=layout.map((f,i)=>{
    const number=i+1,part=f && layout[i-1]===f
    const chosen=selected===number
    const title='Filter '+number+' '
    const tag=`data-n="${number}"`
    const info=f??blank(number,limit)
    const fixed=f?.xo || part
    const control=(key,label)=>numeric(preset,info,key,title+label,tag,params)
    const lock=f?.xo?'Edit in Crossover':'Paired with section '+i
    return `<div class="row band ${f?f.enabled?'':'bypassed':'unity'} ${chosen?'selected':''}" data-row="${number}">
      ${btn('select','',number,'index',`${tag} aria-label="Select filter ${number}" aria-pressed="${chosen}"`)}
      ${fixed?tool(f.xo?'fixed':'select',f.xo?'lock':'link',lock,part&&!f.xo?`data-n="${i}"`:tag,'fixed'):
        btn('enable','','','switch',`${tag} role="switch" aria-label="Enable filter ${number}" aria-checked="${!!f?.enabled}"`)}
      ${fixed?btn(f.xo?'fixed':'select','',icon(f.type,18)+'<span>'+(part?'LR4 · 2/2':types[f.type])+'</span>','type fixed',
        `title="${lock}" data-n="${part?i:number}"`):
        btn('type','',typeLabel(f),'type',`${tag} aria-label="${title}type" aria-haspopup="listbox" aria-expanded="false"`)}
      ${info.type==='BQ'?btn('biquad','edit','Coefficients…','coefficients',`${tag} aria-label="Edit filter ${number} coefficients"`):
        (fixed?`<span class="readonly">${f.frequency}</span>`:control('frequency','frequency'))+
        (hasGain(info.type)?control('gain','gain'):'<span class="none">—</span>')+
        (fixed || isLR4(info.type)?`<span class="readonly" title="1 / √2">${formatted(Math.SQRT1_2,'q')}</span>`:control('q','Q'))}
      ${fixed?'<span></span>':tool('filter-link','link',title+'links',`${tag} ${!f?'disabled':''}`,f&&linked(preset,f.id)?'accent':'')}
    </div>`
  }).join('')
  return `
    <div class="heading">${icon('eq')}<h2>${esc(outputName(mod,ci))}</h2>
      <small id="capacity">${sections(path.filters)} / ${limit}</small><div class="spacer"></div>
      ${ci?btn('auto-eq','','Auto EQ','subtle'):btn('eq-toggle','',path.bypass?'Bypassed':'Enabled',path.bypass?'warning':'accent',
        `aria-pressed="${!path.bypass}" title="Toggle Common EQ for this preset. This view always shows its filters."`)}
      ${btn('import','import','Import','plain')}${btn('export','save','Export','plain')}
    </div>
    <div class="row labels"><div>#</div><div>On</div><div>Type</div><div>Hz</div><div>dB</div><div>Q</div><div></div></div>
    <div class="bank">${rows}</div>
    ${params?`<small class="warning eq-range" role="status">Outside the ${params.editor} range · Q ${params.q.join(' to ')} · Gain ${params.gain.join(' to ')} dB.
      Only the EEPROM editor values will be limited. DSP coefficients use the project values.</small>`:''}
    ${files?'<div id="files">'+files+'</div>':''}`
}

// Do not replace elements between blur and click, including when a unity slot becomes a peak.
export function syncTable({path,ci,profile},selected,keep) {
  const limit=sectionLimit(profile,ci)
  const layout=slots(path.filters,limit)
  $('#capacity').textContent=sections(path.filters)+' / '+limit
  for (const row of document.querySelectorAll('.band')) {
    const n=+row.dataset.row
    const f=layout[n-1]
    row.classList.toggle('selected',n===selected)
    row.querySelector('.index').setAttribute('aria-pressed',String(n===selected))
    if (row.classList.contains('unity') && f) {
      row.classList.remove('unity')
      row.querySelector('.type').innerHTML=typeLabel(f)
      row.querySelector('.switch').setAttribute('aria-checked','true')
      row.querySelector('[data-act=filter-link]').disabled=false
    }
    for (const el of row.querySelectorAll('input')) {
      if (el!==keep) el.value=formatted((f??blank(n,limit))[el.dataset.key],el.dataset.key,ci?null:profile.commonParams)
    }
  }
}

export function typeMenu(button,{path,ci,profile}) {
  const menu=$('#types')
  const n=+button.dataset.n
  const layout=slots(path.filters,sectionLimit(profile,ci))
  const f=layout[n-1]
  const current=f?.type??'unity'
  const choices=['unity',...(ci?Object.keys(types):profile.commonTypes)]
  menu.innerHTML=choices.map(type=>{
    const busy=isLR4(type) && layout[n]!==null && (!f || layout[n]!==f)
    return btn('choose',type,`<span>${types[type]??'Unity · reset'}</span>${type===current?icon('check',15):isLR4(type)?'<small>×2</small>':''}`,
      'plain',`data-n="${n}" data-value="${type}" role="option" aria-selected="${type===current}" ${busy?'disabled title="Needs two free adjacent sections"':''}`)
  }).join('')
  menu.hidden=false
  button.setAttribute('aria-expanded','true')
  const rect=button.getBoundingClientRect()
  menu.style.left=Math.max(4,Math.min(innerWidth-menu.offsetWidth-5,rect.left))+'px'
  menu.style.top=Math.max(4,rect.bottom+menu.offsetHeight>innerHeight-5?rect.top-menu.offsetHeight:rect.bottom)+'px'
  menu.querySelector('[aria-selected=true]').focus({preventScroll:true})
}

export function levels({preset,bank,mod,ci,profile}) {
  return `<div class="heading">${icon('time')}<h2>Levels & delay</h2><span class="spacer"></span><small>${esc(mod.name)}</small></div>
    <div class="form-body">
    ${activeNames(mod).map((out,i)=>{
      const x=bank.paths[i+1],id=`data-id="${x.id}"`
      const control=(key,title)=>numeric(preset,x,key,out+' '+title,id)
      return `<div class="out-strip ${i+1===ci?'current':''}">
        <div class="detail">${btn('focus-path','',esc(out),'plain',`data-c="${i+1}"`)}
          ${btn('links','link',linked(preset,x.id)?'Linked':'Link','plain '+(linked(preset,x.id)?'accent':''),id)}</div>
        <div class="columns"><label>Gain (dB)${control('trim','gain')}</label>
          <label>Delay (ms)${control('delay','delay in milliseconds')}</label>
          <label>Polarity${btn('invert','polarity',x.inverted?'Inverted':'Normal','secondary '+(x.inverted?'accent':''),`${id} aria-pressed="${x.inverted}"`)}</label>
        </div><small data-samples="${x.id}">${delayText(x,profile)}</small></div>`
    }).join('')}
    <h3>Project master · all presets</h3>
    <div class="columns"><label>Volume (dB)${numeric(preset,mod.system,'master','Master volume','data-id="master"')}</label>
    <label>Output${btn('mute','',mod.system.mute?'Muted':'Active','secondary',`aria-pressed="${mod.system.mute}"`)}</label></div>
    <p>Volume and mute affect the project only. Select a routed test signal to see them on the graph.</p>
    </div>`
}

function delayText(x,profile) {
  const count=driverFor(profile.id).dsp.samples(x.delay)
  return `${count} samples · ${(count*1000/profile.rate).toFixed(4)} ms at ${profile.rate/1000} kHz`
}
export function syncLevels({bank,mod,profile},keep) {
  for (const input of document.querySelectorAll('#inspector .number input')) {
    const {id,key}=input.dataset
    const target=id==='master'?mod.system:bank.paths.find(x=>x.id===id)
    if (input!==keep) input.value=formatted(target[key],key)
    if (key==='delay') $(`[data-samples="${id}"]`).textContent=delayText(target,profile)
  }
}
