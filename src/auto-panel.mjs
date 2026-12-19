import { defaultFloor, maxCutQ, maxBoostQ, boostDecayMs, eqSource, studyEQ, fitEQ, eqPreview } from './auto-eq.mjs'
import { scaledResponse } from './dsp.mjs'
import { hasPhase } from './exchange.mjs'
import { check, group } from './project.mjs'
import { outputName } from './routing.mjs'
import { track } from './analytics.mjs'
import { formatted } from './bank.mjs'
import { smoothMagnitude, smoothingOptions } from './plot.mjs'
import { $, esc, icon, line, num, options } from './ui.mjs'

const hz=n=>Number(n.toFixed(1))+' Hz'
const db=n=>(Math.abs(n)<.005?0:n).toFixed(2)+' dB'
const relative=(fn,level)=>scaledResponse(fn,10**(-level/20))
const bands=new WeakMap()

export function autoPanel(ctx,asset,plot,before,done) {
  const {path,profile,mod,ci,preset}=ctx
  const source=eqSource(ctx,asset)
  const {free,guide,low,high,reference,estimate,autoBW2}=source
  const band=bands.get(asset)??{}
  const refInput=(name,label,frequency)=>`<label>${label} (Hz)
    <input type="number" step="any" min="20" max="20000" name="${name}"
      value="${band[name]??''}" placeholder="Auto · ${Number(frequency.toFixed(1))}"></label>`
  const targets=guide?{full:'Full · '+guide.label,before:'Before · '+(guide.before?'BW2':'Flat')}:{full:'Flat'}
  const bassTargets=guide?{full:'Full · '+guide.label.replace(' target','')+' + BW2',before:'Before · BW2'}:{full:'BW2'}
  const woofer=ci===1
  const targetInput=(name,label,placeholder,attrs='')=>`<label>${label}
    <input name="${name}" type="number" step="any" value="${band[name]??''}" placeholder="${placeholder}" ${attrs}></label>`
  const linked=group(preset,path.id,'trim').length
  $('#inspector').innerHTML=`
    <div class="heading">${icon('eq')}<h2>Auto EQ · ${esc(outputName(mod,ci))}</h2>
      <div class="tabs"><button class="active" id="shape">Filters</button><button id="normalize">Normalize</button></div>
    </div>
    <form id="auto-eq">
      <div class="form-body">
        <div class="detail"><strong title="${esc(asset.name)}">${esc(asset.name)}</strong><small>${free.length} free sections</small></div>
        <div class="columns">
          <label>Acoustic target<select name="stage" ${guide?'':'disabled'}>${options(targets,before?'before':'full')}</select></label>
          <label id="fit-smoothing">Smoothing<select name="smooth">${smoothingOptions(0)}</select></label>
        </div>
        ${woofer?`<fieldset id="fit-target" class="columns">
          ${targetInput('targetLevel','Reference (dB before offset)',estimate?'Auto · '+estimate.level.toFixed(2):'Auto')}
          ${targetInput('bw2','BW2 target (Hz)',autoBW2?
            (guide?.bass?'Crossover · ':'Auto · ')+Number(autoBW2.toFixed(1)):'Flat','min="20" max="20000"')}
        </fieldset>`:''}
        <fieldset class="columns" id="fit-band">
          ${num('from',band.from??low,'From (Hz)','min="20" max="20000"')}
          ${num('to',band.to??high,'To (Hz)','min="20" max="20000"')}
          ${guide?num('floor',band.floor??defaultFloor,'Target floor (dB)','max="0"'):''}
        </fieldset>
        ${reference?`<fieldset class="columns" id="fit-reference">
          ${refInput('refFrom','Reference from',reference[0])}
          ${refInput('refTo','Reference to',reference[1])}
        </fieldset>`:''}
        <fieldset id="fit-limits" class="columns">
          <label>Sections<input type="number" name="count" required min="1" max="${free.length}" value="${Math.min(6,free.length)}"></label>
          ${num('maxQ',maxCutQ,'Max Q',`min="0" max="${maxCutQ}"`)}
          ${num('boost',6,'Boost (dB)','min="0"')}
          ${num('cut',18,'Cut (dB)','min="0"')}
          <small>Boost · Q ≤ ${maxBoostQ} · T60 ≤ ${boostDecayMs} ms</small>
        </fieldset>
        <div id="level-options" hidden>
          <label>Desired level (dB, including measurement offset)
            <input name="reference" type="number" step="any" placeholder="Enter desired level"></label>
          <p>Match the mean level relative to the target in ${reference?'the reference band':'its −3 dB passband'}. Uses the current project filters.</p>
          ${linked>1?`<p class="warning">Gain is linked. All ${linked} linked outputs will change.</p>`:''}
        </div>
        <div id="fit-report" class="details"></div>
        <div id="fit-rows"></div>
        <p id="fit-note"></p>
      </div>
      <div class="commit"><p role="alert"></p>
        <div class="actions"><small role="status"></small><span class="spacer"></span>
          <button type="button" class="secondary" name="cancel">Cancel</button>
          <button class="primary" name="fit">Fit EQ</button>
          <button type="button" class="primary" name="apply" disabled>Apply EQ</button>
        </div>
      </div>
    </form>`
  const form=$('#auto-eq'), t=form.elements
  const status=form.querySelector('[role=status]'),alert=form.querySelector('[role=alert]')
  const report=$('#fit-report'),rows=$('#fit-rows'),note=$('#fit-note')
  const hidden=new Set(['Correction'])
  let study,start,proposal,limits,filters,level=false,running=false,scale=18
  const smooth=()=>level?0:+t.smooth.value
  const cancel=()=>done(null)
  t.cancel.onclick=cancel
  $('.graph').classList.remove('time')
  plot.canvas.setAttribute('aria-label','Auto EQ preview · magnitude and phase')
  function draw() {
    const lines=[]
    const ref=t.reference.value===''?start?.pass??0:+t.reference.value
    const add=(name,color,fn,noPhase=false,dash=false,primary=false)=>{
      const smoothed=smooth() && name!=='Correction'?smoothMagnitude(fn,smooth()):null
      lines.push({name,color,fn,noPhase,dash,primary,smoothed,delay:path.delay+(asset.baseline?.[1].delay??0)})
    }
    if (study) {
      const noPhase=!hasPhase(asset)
      add('Current','#ff8caf',relative(study.current,level?ref:start.level),noPhase,!!proposal)
      if (proposal) {
        add(level?'Normalized':'Proposed','#4be1c4',relative(proposal.fn,level?ref:proposal.stats.level),noPhase,false,true)
        if (proposal.correction) add('Correction','#93baff',proposal.correction)
      }
      add('Target','#ffe680',study.target,false,true)
    }
    if (lines.every(s=>hidden.has(s.name))) hidden.delete('Current')
    $('#graph-tools').innerHTML=`<div class="legend">${lines.map(s=>
      `<button class="plain ${hidden.has(s.name)?'off':''}" data-curve="${s.name}" aria-pressed="${!hidden.has(s.name)}">
      <i style="--line:${s.color}" class="${s.dash?'dashed':''}"></i>${s.name}</button>`).join('')}</div>
      <select aria-label="Magnitude range" id="fit-range">${options({12:'+12 / −18 dB',18:'+18 / −36 dB',36:'±36 dB'},scale)}</select>`
    for (const b of document.querySelectorAll('[data-curve]')) b.onclick=()=>{
      const key=b.dataset.curve
      if (hidden.has(key)) hidden.delete(key)
      else if (lines.filter(s=>!hidden.has(s.name)).length>1) hidden.add(key)
      draw()
    }
    $('#fit-range').onchange=e=>{ scale=+e.target.value; draw() }
    const band=study && (level?study.band:[study.low,study.high])
    const label=level?(reference?'Reference band':'Passband'):'Fit band'
    let alignment=study?.anchor!=null?'Reference '+db(study.anchor):'Median aligned'
    if (woofer && study?.anchor!=null && asset.offset)
      alignment='Reference '+db(study.anchor-asset.offset)+' ('+db(study.anchor)+' after offset)'
    $('#plot-footer').innerHTML=study?`<strong>${label} · ${band?band.map(hz).join(' – '):'Unavailable'}</strong>
      <small>${level?'Relative to '+db(ref):alignment+' · Gain unchanged'}</small>`:''
    plot.update(lines.filter(s=>!hidden.has(s.name)),null,null,null,scale,null,
      band && {range:band,weight:study.weightAt})
  }

  function show() {
    const after=proposal?.stats
    const metric=(label,k)=>line(label,db(start[k])+(after?' → '+db(after[k]):''))
    const details=[]
    if (level) {
      details.push(line(reference?'Reference mean':'Mean in passband',start.pass===null?'Unavailable':db(start.pass)+(after?' → '+db(after.pass):'')),
        line('Output gain',db(path.trim)+(proposal?' → '+db(proposal.trim):'')))
    } else {
      if (woofer && estimate) details.push(line('Baffle step · natural BW2',hz(estimate.baffle)+' · '+hz(estimate.rolloff)))
      if (reference && !woofer) details.push(metric('Reference mean','pass'))
      if (woofer || study.refOnly.length || smooth()) details.push(metric(woofer?'Weighted fit error':'Fit error','loss'))
      details.push(metric('Mean absolute error','mae'),metric('RMS error','rms'),metric('Max error','peak'))
      if (proposal) details.push(line('Correction',`−${proposal.cut.toFixed(2)} / +${db(proposal.boost)}`))
    }
    if (proposal) details.push(line('Electrical peak · full path',db(proposal.peak)))
    report.innerHTML=details.join('')
    note.className=''
    note.textContent=''
    if (level && proposal) note.textContent='Filters, delay and polarity stay unchanged.'
    if (!level) {
      note.textContent=smooth()?'Smoothing affects the fit and graph. Error statistics use the raw response.':'Existing sections and links stay fixed.'
      if (woofer) {
        note.textContent=(estimate?'Auto uses the lower baffle plateau. The model limits boost in dips. ':
          'No clear roll-off. Using the measured level unless overridden. ')+
          'Orange marks reduced weight. Clear a target field to restore its default.'
      } else if (after && after.dip<-.5 && -start.dip>limits.boost) {
        note.className='warning'
        note.textContent=`Remaining dip at ${hz(after.dipHz)} · ${db(after.dip)} relative to target. Check the boost limit and measurement.`
      }
    }
    draw()
  }

  function preview() {
    proposal=null
    t.apply.disabled=true
    alert.textContent=''
    try {
      check(form.checkValidity(),'Check the highlighted values.')
      proposal=eqPreview(ctx,study,filters)
      check(proposal.boost<=limits.boost+.0001 && proposal.cut<=limits.cut+.0001,'Combined correction exceeds the boost or cut limit.')
      t.apply.disabled=false
      status.textContent=filters.length+' new · '+(free.length-filters.length)+' free'
    } catch (e) { alert.textContent=e.message }
    show()
  }
  function update() {
    study=start=proposal=null
    rows.innerHTML=report.innerHTML=note.textContent=status.textContent=alert.textContent=''
    t.fit.hidden=level
    t.fit.disabled=t.apply.disabled=true
    t.apply.hidden=!level
    t.apply.textContent=level?'Apply gain':'Apply EQ'
    delete form.dataset.dirty
    if (woofer) {
      $('#fit-target').hidden=$('#fit-target').disabled=level
      if (reference) $('#fit-reference').hidden=$('#fit-reference').disabled=!level
      const labels=!guide?.bass && (t.bw2.value || autoBW2)?bassTargets:targets
      for (const option of t.stage.options) option.textContent=labels[option.value]
    }
    try {
      if (!level) check(free.length,'No free sections. Reset a filter to Unity or use Normalize.')
      check(form.checkValidity(),'Check the highlighted values.')
      if (!level) check(+t.maxQ.value>0,'Max Q must be positive.')
      const ref=reference && (level || !woofer) && [+t.refFrom.value || reference[0],+t.refTo.value || reference[1]]
      if (ref) check(ref[0]<ref[1],'Check the reference band limits.')
      const range={from:+t.from.value,to:+t.to.value,floor:t.floor?+t.floor.value:defaultFloor}
      const selection=level && ref?{from:ref[0],to:ref[1],floor:-Infinity}:range
      check(selection.from<selection.to,'From must be below To.')
      const bw2=t.bw2?.value?t.bw2.valueAsNumber:undefined
      const targetLevel=t.targetLevel?.value?t.targetLevel.valueAsNumber:undefined
      study=studyEQ(source,{...selection,reference:ref||undefined,before:t.stage.value==='before',smoothing:smooth(),
        normalize:level,bw2,targetLevel})
      if (!level || !ref) Object.assign(band,range)
      if (!level && woofer) Object.assign(band,{targetLevel:t.targetLevel.value,bw2:t.bw2.value})
      if (ref) Object.assign(band,{refFrom:t.refFrom.value,refTo:t.refTo.value})
      bands.set(asset,band)
      start=study.stats(study.current)
      if (woofer && !level && !estimate && targetLevel===undefined)
        t.targetLevel.placeholder='Auto · '+(start.level-asset.offset).toFixed(2)
      if (level) check(start.pass!==null,'The selection does not include the −3 dB passband.')
      if (level && t.reference.value!=='') {
        const trim=path.trim+(+t.reference.value-start.pass)
        check(trim>=profile.trim[0] && trim<=profile.trim[1],`Required gain ${db(trim)} exceeds the output range. Check reference and offset.`)
        proposal={...eqPreview(ctx,study,[],trim),trim}
        t.apply.disabled=Math.abs(trim-path.trim)<1e-6
      } else if (!level) t.fit.disabled=false
    } catch (e) { alert.textContent=e.message }
    if (start) show()
    else draw()
  }

  form.onsubmit=async e=>{
    e.preventDefault()
    if (running || level || t.fit.disabled) return
    running=true
    form.dataset.dirty='yes'
    form.querySelector('.form-body').inert=true
    t.fit.disabled=true
    $('#shape').disabled=$('#normalize').disabled=true
    status.textContent='Fitting…'
    t.cancel.textContent='Stop'
    limits={count:+t.count.value,boost:+t.boost.value,cut:+t.cut.value,maxQ:+t.maxQ.value}
    track('auto_eq_start')
    let outcome='failed'
    try {
      const result=await fitEQ(study,limits,n=>{
        check(form.isConnected,'Cancelled')
        status.textContent=`Fitting · ${n} / ${limits.count}`
      })
      if (!form.isConnected) return
      filters=result.filters
      outcome=filters.length?'success':'no_change'
      if (!filters.length) {
        status.textContent='No useful change'
        note.textContent=!woofer && -start.dip>limits.boost?`Dip at ${hz(start.dipHz)} · ${db(start.dip)} exceeds the boost limit.`:
          'No section improved the mean absolute error by 0.001 dB within the limits.'
        delete form.dataset.dirty
        return
      }
      const input=(i,key,min,max)=>{
        const f=filters[i],value=Math.min(max,Math.max(min,+formatted(f[key],key)))
        return `<input type="number" step="any" required data-index="${i}" data-param="${key}"
          aria-label="Section ${f.slot} ${key}" value="${value}" min="${min}" max="${max}">`
      }
      rows.innerHTML=`<div class="labels"><b>#</b><b>Type</b><b>Hz</b><b>dB</b><b>Q</b></div>`+filters.map((f,i)=>
        `<div><span>${f.slot}</span><span>${icon(f.type,16)} ${f.type}</span>
          ${input(i,'frequency',study.low,study.high)}${input(i,'gain',-limits.cut,limits.boost)}
          ${input(i,'q',0,limits.maxQ)}</div>`).join('')
      t.fit.hidden=true
      t.apply.hidden=false
      preview()
    } catch(e) {
      if (form.isConnected) { alert.textContent=e.message; delete form.dataset.dirty }
    } finally {
      track('auto_eq_finish',{dsp_result:form.isConnected?outcome:'cancelled'})
      if (form.isConnected) {
        running=false
        form.querySelector('.form-body').inert=false
        t.cancel.textContent='Cancel'
        $('#shape').disabled=$('#normalize').disabled=false
      }
    }
  }
  form.oninput=e=>{
    const {index,param}=e.target.dataset
    if (!param) return update()
    filters[index][param]=e.target.valueAsNumber
    preview()
  }
  t.apply.onclick=()=>done(proposal.next,level?null:filters[0].slot)
  $('#shape').onclick=$('#normalize').onclick=e=>{
    if (level===(e.target.id==='normalize')) return
    level=!level
    $('#shape').classList.toggle('active',!level)
    $('#normalize').classList.toggle('active',level)
    $('#fit-limits').hidden=$('#fit-limits').disabled=$('#fit-smoothing').hidden=level
    $('#fit-band').hidden=$('#fit-band').disabled=level && !!reference
    $('#level-options').hidden=t.reference.disabled=!level
    update()
  }
  t.reference.disabled=true
  update()
}
