import { width } from './dsp.mjs'
import { input, system } from './settings.mjs'
import { limiter } from './limiter.mjs'
import { applyCrossover, check, draft, validate } from './project.mjs'
import { outputOrder, outputName, sameLayout } from './routing.mjs'
import { newCrossover, subModes, corrections, correctionMode } from './crossover.mjs'
import { $, esc, options, btn, icon, tick, value } from './ui.mjs'

function crossover({p,mi,pi,bank,mod}) {
  const order=outputOrder(mod)
  const names=order.map(c=>esc(outputName(mod,c)))
  const plan=bank.xo??newCrossover(Array(names.length-1).fill(null))
  const peers=p.modules.flatMap((m,i)=>i!==mi && sameLayout(mod,m)?[i]:[])
  const fixedIds=b=>b.paths.flatMap(path=>path.filters.filter(f=>f.xo).map(f=>f.id))
  const fixed=fixedIds(bank)
  const linked=p.presets[pi].links.filter(l=>l.ids.some(id=>fixed.includes(id))).flatMap(l=>l.ids)
  const together=i=>{
    const other=p.presets[pi].banks[i]
    return JSON.stringify(other.xo)===JSON.stringify(bank.xo) &&
      (fixed.length?fixedIds(other).some(id=>linked.includes(id)):p.modules.length===2)
  }
  const scope=data=>[mi,...peers.filter(i=>data.has('pair'+i))]
  const frequency=(name,label,frequency,placeholder)=>`
    <label class="hz-field"><input name="${name}" aria-label="${label} frequency" type="number" step="any"
      inputmode="decimal" placeholder="${placeholder}" value="${frequency??''}"><span>Hz</span></label>`
  const controls=plan.edges.map((edge,i)=>{
    const label=names[i]+' ↔ '+names[i+1]
    return `<section class="split">
      <div class="split-row">
        <strong>${label}</strong>
        <label><select name="kind${i}" aria-label="${label} acoustic target">${options(['LR4','BW2'],edge?.kind??'LR4')}</select></label>
        ${frequency('freq'+i,label,edge?.hz,'Manual')}
      </div>
      <fieldset class="stages">
        <legend>Apply single BW2 stage only</legend>
        ${tick('low'+i,edge?.low,names[i]+' · LP')}
        ${tick('high'+i,edge?.kind!=='LR4' || edge.high,names[i+1]+' · HP')}
      </fieldset>
    </section>`
  }).join('')
  const external=order[0]===1
  const sub=plan.sub
  const correction=plan.correction??correctionMode(plan)??'LP'
  return {
    title:'Crossover',glyph:'split',
    body:`
      <div class="split-row split-labels"><span>Band pair</span><span>Acoustic target</span><span>Frequency</span></div>
      ${controls}
      ${order.length===3?`<label class="correction" hidden>3-way correction
        <select name="correction">${options(corrections,correction)}</select>
      </label>`:''}
      ${external?`<section class="split external">
        <div class="split-row">
          <strong>External sub ↔ ${names[0]}</strong>
          <label><select name="sub" aria-label="External sub acoustic target">${options(subModes,sub.mode)}</select></label>
          ${frequency('hz','External sub',sub.mode==='off'?null:sub.hz,'Off')}
        </div>
      </section>`:''}
      <p class="stage-hint">For a single stage, tune to BW2 in EQ → Before crossover.</p>
      ${peers.map(i=>tick('pair'+i,together(i),'Also apply to '+esc(p.modules[i].name))).join('')}
      <div id="impact"></div>`,
    setup(form) {
      const t=form.elements
      const update=()=>{
        for (const [i,group] of form.querySelectorAll('.stages').entries()) {
          const kind=t['kind'+i]
          kind.disabled=t['freq'+i].value===''
          group.disabled=kind.disabled || kind.value!=='LR4'
          group.hidden=kind.value!=='LR4'
        }
        if (t.correction) t.correction.parentElement.hidden=
          t.kind0.disabled || t.kind1.disabled || t.kind0.value!=='LR4' || t.kind1.value!=='LR4'
        if (external) t.sub.disabled=t.hz.value===''
      }
      form.addEventListener('input',update)
      update()
    },
    apply(next,data) {
      const frequencies=plan.edges.map((_,i)=>data.get('freq'+i)===''?null:value(data,'freq'+i))
      const updated=newCrossover(frequencies,data.get('correction'))
      updated.edges.forEach((edge,i)=>{
        if (!edge) return
        edge.kind=data.get('kind'+i)
        edge.low=data.has('low'+i)
        edge.high=data.has('high'+i)
      })
      if (data.has('sub')) updated.sub={mode:data.get('sub'),hz:value(data,'hz')}
      applyCrossover(next,pi,scope(data),updated)
    },
    impact(next,data) {
      const {paths,xo}=next.presets[pi].banks[mi]
      if (!xo) return ''
      const reserved=order.flatMap((c,i)=>{
        const fixed=paths[c].filters.filter(f=>f.xo)
        if (!fixed.length) return []
        const slots=fixed.map(f=>{
          const range=width(f)===2?f.slot+'–'+(f.slot+1):f.slot
          const type=f.type==='AP'?'All-pass':f.type.slice(0,2)+' '+(width(f)===2?'LR4':'BW2')
          return `<span><b>${range}</b> ${type} · ${f.frequency} Hz</span>`
        }).join('')
        return [`<div class="reserved"><strong>${names[i]}</strong><div>${slots}</div></div>`]
      })
      const repeated=scope(data).some(m=>next.presets[pi].banks[m].paths.some(path=>
        path.filters.some(f=>f.xo) && path.filters.some(f=>!f.xo && ['LP4','HP4'].includes(f.type))))
      return `${reserved.length?'<h3>Fixed EQ sections</h3>'+reserved.join(''):''}
        ${xo.sub.mode==='target'?'<small>Natural BW2 roll-off uses no DSP section.</small>':''}
        ${repeated?'<small class="warning">Manual LR4 filters remain in the signal path. Check for duplicate slopes.</small>':''}`
    },
  }
}

// Only Apply commits a settings preview, including both speakers of a pair.
const panels={system,input,limiter,crossover}
export const hasPanel=(profile,page)=>Object.hasOwn(panels,page) && (page!=='limiter' || !!profile.limiter)

export function setupPanel(page,ctx,done,preview) {
  const config=panels[page](ctx)
  $('#inspector').innerHTML=`
    <div class="heading">${icon(config.glyph)}<h2>${config.title}</h2><span class="spacer"></span><small>${esc(ctx.mod.name)}</small></div>
    <form id="config">
      <div class="form-body">${config.body}</div>
      <div class="commit"><p role="alert"></p>
        <div class="actions"><small id="status"></small><span class="spacer"></span>
          ${btn('revert','','Reset','secondary')}<button class="primary" disabled>Apply to project</button>
        </div>
      </div>
    </form>`
  const form=$('#config')
  config.setup?.(form)
  const alert=form.querySelector('[role=alert]')
  const submit=form.querySelector('.primary')
  let pending=null
  const update=()=>{
    const data=new FormData(form)
    const next=draft(ctx.p)
    try {
      check(form.checkValidity(),'Check the highlighted values.')
      config.apply(next,data)
      validate(next,false)
      alert.textContent=''
      if (config.impact) $('#impact').innerHTML=config.impact(next,data)
      pending=next
      submit.disabled=false
      preview(next)
    } catch(e) {
      pending=null
      submit.disabled=true
      alert.textContent=e.message
      if (config.impact) $('#impact').innerHTML=''
      preview(ctx.p)
    }
  }
  form.oninput=()=>{
    form.dataset.dirty='yes'
    $('#status').textContent='Preview'
    update()
  }
  form.onsubmit=e=>{
    e.preventDefault()
    if (pending) done(pending)
  }
  form.querySelector('[data-act=revert]').onclick=()=>done(null)
  if (config.impact) $('#impact').innerHTML=config.impact(ctx.p,new FormData(form))
}
