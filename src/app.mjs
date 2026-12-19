import { types, slots, isLR4, sum, scaledResponse, design as designRow, sectionLimit } from './dsp.mjs'
import { defaultProfile, profileFor, driverFor } from './drivers.mjs'
import { Editor, createProject, draft, validate, setValue, link, group, items, fields } from './project.mjs'
import { measurement, hasPhase, parseBiquads, formatBiquad } from './exchange.mjs'
import { Plot, colors, smoothMagnitude, smoothingOptions } from './plot.mjs'
import { autoPanel } from './auto-panel.mjs'
import { track, trackCrossover } from './analytics.mjs'
import { TimePlot, windows } from './time-plot.mjs'
import { $, icon, esc, options, field, select, btn, tool, notify, modal } from './ui.mjs'
import { devices } from './devices.mjs'
import { moduleDialog } from './module-dialogs.mjs'
import { exchangeDialog, biquadOptions } from './files.mjs'
import { projectStorage } from './storage.mjs'
import { setupPanel, hasPanel } from './panels.mjs'
import { routeGain, activeCount, activeNames, outputOrder, outputName as nameOf } from './routing.mjs'
import { acousticBands, beforeCrossover, correctionMode, splitDeviation } from './crossover.mjs'
import { filterTable, levels, syncTable, syncLevels, typeMenu, editSlot, setBiquads, units } from './bank.mjs'

const $$=sel=>document.querySelectorAll(sel)
const editor=new Editor(createProject())
const plot=new Plot($('#plot'),drag)
const time=new TimePlot(()=>plot.redrawTime())
const inputKey='dsp-op:time-input'
try { time.input=localStorage.getItem(inputKey) || time.input } catch { /* use Auto */ }
const views={frequency:'Magnitude + phase',time:'Impulse + step',impulse:'Impulse',step:'Step'}
const inputHints={auto:'Pan ↔ · Pinch or wheel to zoom',trackpad:'Swipe ↔ to pan · Pinch to zoom',mouse:'Drag to pan · Wheel to zoom'}
const timeHelp=()=>inputHints[time.input]+' · Shift for amplitude · Double-click to reset'
const storage=projectStorage(editor,showProject,renderBar)
const pathColor=(m,c)=>colors[activeCount(m)===3 && !m.subwoofer?[0,1,3,2][c]:c]
const names={frequency:'Frequency',gain:'Gain',q:'Q',enabled:'Enabled',trim:'Output gain',
  inverted:'Invert polarity',delay:'Delay'}

let mi=0,ci=1,pi=0,selected=1,compare=-1,asset=null,page='eq'
let hidden=new Set(['sum']),overlay='selected',design=false,signal='eq',beforeSplit=false
let scale=18,crossoverScale=6,smoothing=0
let responseView='frequency',preview=null,configPreview=null,lastWheel=null
const snapshot=(p=editor.current)=>{
  const preset=p.presets[pi], mod=p.modules[mi], bank=preset.banks[mi], path=bank.paths[ci]
  return {p,preset,mod,bank,path,mi,ci,pi,profile:profileFor(mod)}
}
const usb=devices({editor,storage,snapshot,reset,selectModule,render,route})
const getPaths=(preset,c)=>[preset.banks[mi].paths[0],preset.banks[mi].paths[c]]
const filterAt=(path,n=selected)=>slots(path.filters)[n-1]
const currentTitle=()=>nameOf(snapshot(configPreview??editor.current).mod,ci)
const fileName=()=>`${snapshot().mod.name} · ${currentTitle()}`
const loadAsset=()=>{ asset=editor.current.assets.findLast(a=>a.m===mi && a.c===ci)??null }

function renderBar() {
  const {p,preset}=snapshot()
  const dirty=p!==editor.saved
  document.title=`${dirty?'• ':''}${p.name} — DSP Operator`
  $('#bar').innerHTML=`
    <div class="brand">${icon('logo',23)}<span>DSP Operator</span></div>
    <div class="project-menu">
      ${btn('menu-project','open',`<span>${esc(p.name)}</span><i title="Unsaved edits" ${dirty?'':'hidden'}></i>${icon('down',14)}`,'plain')}
      <div class="dropdown" hidden>
        ${btn('new','plus','New project')}
        ${btn('settings','edit','Rename project')}
        ${btn('open','open','Open project')}
        ${btn('save-as','disk','Save as…')}
      </div>
    </div>
    <div class="presets">
      <div class="tabs">${p.presets.map((pr,i)=>btn('preset','',i+1,pi===i?'active':'',`data-i="${i}" title="${esc(pr.name)}" aria-label="Preset ${i+1} · ${esc(pr.name)}" aria-pressed="${pi===i}"`)).join('')}</div>
      ${btn('rename','',`<span>${esc(preset.name)}</span>${icon('edit',13)}`,'plain rename','title="Rename preset"')}
      ${tool('duplicate','copy','Duplicate preset')}${tool('compare','compare','Compare presets',page==='crossover'?'disabled':'',page!=='crossover' && compare>=0?'accent':'')}
    </div>
    <div class="spacer"></div>
    <div class="history">${tool('undo','undo','Undo (Ctrl/⌘ Z)',editor.undoStack.length?'':'disabled')}
    ${tool('redo','redo','Redo (Ctrl/⌘ Shift Z)',editor.redoStack.length?'':'disabled')}</div>
    ${btn('open','open','<span>Open</span>','secondary open-btn','aria-label="Open project"')}
    <div class="save-group">${btn('save','disk','<span>Save</span>','primary',`aria-label="Save project" title="${esc(storage.label()??'Choose save location')}"`)}
    ${tool('save-as','down','Save as…','','primary')}</div>`
  usb.presetMarkers()
}

function route() {
  const {mod,profile}=snapshot()
  const panel=(name,glyph,title)=>btn('panel',glyph,title,page===name?'active':'',`data-page="${name}" aria-pressed="${page===name}"`)
  const path=c=>{
    const active=c===ci && page==='eq'
    const content=c?`<i style="background:${pathColor(mod,c)}"></i><span>${esc(nameOf(mod,c))}</span>`:nameOf(mod,c)
    return btn('path',c?'':'eq',content,active?'active':'',
      `data-c="${c}" aria-pressed="${active}" style="--ink-active:${pathColor(mod,c)}" title="${c?'Output '+c:'Common EQ'}"`)
  }
  $('#route').innerHTML=`
    <div class="flow">
      ${panel('input','sliders','Input')}${path(0)}${activeCount(mod)>1?panel('crossover','split','Crossover'):''}
      <div class="outputs">${outputOrder(mod).map(path).join('')}</div>
      ${panel('levels','time','Levels & delay')}${profile.limiter?panel('limiter','level','Limiter'):''}
    </div>
    ${usb.toolbar(page)}`
  const tabs=$('.devices .tabs'),active=tabs.querySelector('.active')
  tabs.scrollLeft=active.offsetLeft-tabs.offsetLeft-(tabs.clientWidth-active.offsetWidth)/2
}

function selectModule(i) {
  mi=i
  loadAsset()
  render()
}

function crossoverLines(bands,mod) {
  const lines=bands.map(({channel,final})=>({
    id:'xo'+channel,name:nameOf(mod,channel),color:pathColor(mod,channel),fn:final,fill:true,
  }))
  if (lines.length>1) lines.push({id:'xo-sum',name:'Target sum',color:'#f5f7fb',
    fn:sum(lines.map(line=>line.fn)),primary:true,dash:true})
  return lines
}

function crossoverFooter(plan,profile,temporal) {
  const peak=splitDeviation(plan,profile)
  if (!peak) return `<strong>Acoustic targets${correctionMode(plan)?' · Cascaded LR4':''}</strong>
    <small>${temporal?timeHelp():'0 dB reference · No EQ, gain or delay'}</small>`
  const {db,hz,warning}=peak
  const value=(db>0?'+':'')+db.toPrecision(4).replace('-','−')
  return `<strong role="status" class="${warning?'warning':''}">${warning?'Warning · ':''}Max deviation ${value} dB at ${hz.toFixed(1)} Hz</strong>
    <small>±0.5 dB${plan.sub.mode==='off'?' · 20 Hz–20 kHz':' · Excludes external sub'}</small>`
}

function responses(p,guide,before) {
  const {preset,bank,path,mod,profile}=snapshot(p)
  const {transfer,designBank}=driverFor(mod.profile).dsp
  const lines=[]
  const maxDelay=Math.max(...bank.paths.slice(1).map(x=>x.delay))
  function add(id,name,color,fn,opts={}) { lines.push({id,name,color,fn,...opts}) }
  const mainColor=pathColor(mod,ci)
  function routed(b,c,fn,preview=true) {
    return scaledResponse(fn,routeGain(mod,b,c,signal,preview))
  }
  const paths=(pr,c)=>before && c===ci?beforeCrossover(pr.banks[mi],c):getPaths(pr,c)
  if (ci===0) add('common','Common EQ',mainColor,transfer([path]),{primary:true,fill:true})
  else if (before) {
    add('eqBefore','EQ before crossover',mainColor,routed(bank,ci,transfer(paths(preset,ci))),{primary:true,fill:true,delay:path.delay})
  } else {
    const outputs=activeNames(mod).map((out,i)=>{
      const fn=routed(bank,i+1,transfer(getPaths(preset,i+1)))
      add('ch'+i,out,pathColor(mod,i+1),fn,{primary:i+1===ci,fill:true,delay:bank.paths[i+1].delay})
      return fn
    })
    if (outputs.length>1) add('sum','Sum','#dfe7ef',sum(outputs),{dash:true,delay:maxDelay})
  }
  if (design) {
    const fn=transfer(ci?paths(preset,ci):[path],designBank)
    add('design','Design','#fbfbfd',ci?routed(bank,ci,fn,false):fn,{dash:true,delay:path.delay})
  }
  if (compare>=0) {
    const ref=p.presets[compare]
    const fn=transfer(ci?paths(ref,ci):[ref.banks[mi].paths[0]])
    add('compare',`P${compare+1} · ${ref.name}`,'#b4a1ff',ci?routed(ref.banks[mi],ci,fn):fn,{dash:true,delay:ref.banks[mi].paths[ci].delay})
  }
  const a=asset && p.assets.includes(asset) && asset.m===mi && asset.c===ci?asset:null
  if (a) {
    const data={noPhase:!hasPhase(a),recordings:[a],rate:a.rate}
    add('data',a.kind==='fir'?'FIR':'Measured','#ff8caf',measurement(a,null,profile),{...data,dash:true})
    if (a.kind!=='fir') {
      add('predicted',before?'Driver + EQ':'Predicted','#8bb8ff',routed(bank,ci,measurement(a,paths(preset,ci),profile)),{...data,delay:path.delay+(a.baseline?.[1].delay??0)})
      const matches=activeNames(mod).map((_,i)=>i+1===ci?a:p.assets.findLast(x=>x.m===mi && x.c===i+1 &&
        x.position===a.position && x.kind!=='fir' && x.timed && hasPhase(x)))
      if (!before && matches.length>1 && matches.every(x=>x && x.timed && hasPhase(x)))
        add('acoustic','Acoustic sum','#a9e27f',sum(matches.map(x=>routed(bank,x.c,measurement(x,getPaths(preset,x.c),profile)))),
          {delay:maxDelay,recordings:matches,rate:a.rate})
    }
  }
  if (guide) add('target',before?'BW2 target':guide.label,'#ffe680',before?guide.before:guide.final,{dash:true,primary:true})
  if (page==='eq' && overlay!=='off') {
    const layout=slots(path.filters,sectionLimit(profile,ci))
    for (const [i,f] of layout.entries()) {
      if (!f?.enabled || before && f.xo || (overlay==='selected' && i+1!==selected)) continue
      const part=isLR4(f.type)?{...f,type:f.type.slice(0,2),q:Math.SQRT1_2}:f
      const active=i+1===selected
      const row={...part,slot:1}
      const fn=transfer([{filters:[row]}],designBank)
      if (active) add('section','Biquad '+selected,'#eee8a9',fn,{dash:true})
      else lines.unshift({id:'others',color:mainColor+'77',fn,faint:true})
    }
  }
  return lines
}

function plotScale(temporal,selectedScale) {
  if (!temporal) {
    const ranges={12:'+12 / −18 dB',18:'+18 / −36 dB',36:'±36 dB'}
    if (page==='crossover') ranges[6]='+6 / −60 dB'
    return `<select id="scale" aria-label="Magnitude range">${options(ranges,selectedScale)}</select>`
  }
  return `<select id="time-span" aria-label="Time window"><option value="0">Auto</option>
    <option value="custom" hidden></option>
    ${windows.map(ms=>`<option value="${ms}">${ms} ms</option>`).join('')}</select>`
}

function draw(p=configPreview??editor.current,header=true) {
  const {path,mod,profile,bank}=snapshot(p)
  const crossover=page==='crossover'
  const selectedScale=crossover?crossoverScale:scale
  const bands=(crossover || page==='eq' && ci)?acousticBands(bank.xo,profile,outputOrder(mod)):[]
  const guide=!crossover && bands.find(b=>b.channel===ci)
  const before=beforeSplit && !!guide?.before
  const temporal=responseView!=='frequency'
  const all=crossover?crossoverLines(bands,mod):responses(p,guide,before)
  const lines=temporal?all.filter(s=>!s.noPhase):all
  const measured=page==='eq' && !temporal && lines.some(s=>s.id==='predicted')
  const shown=lines.filter(s=>!s.faint && s.id!=='design')
  if (shown.length && shown.every(s=>hidden.has(s.id))) hidden.delete(shown[0].id)
  if (header) {
    $('.graph').classList.toggle('time',temporal)
    plot.canvas.setAttribute('aria-label',views[responseView]+(temporal?' in milliseconds':' from 20 Hz to 20 kHz'))
    let help=page==='eq'?'Double-click · add &nbsp; / &nbsp; Drag · Hz &amp; dB &nbsp; / &nbsp; Scroll or handles · Q &nbsp; / &nbsp; Shift · fine':
      'Project response · '+esc(currentTitle())
    if (temporal) help=lines.length<all.length?'Measurement needs phase for time response':
      lines.some(s=>!s.fn.impulse)?'≈ Band-limited estimate':timeHelp()
    $('#graph-tools').innerHTML=`
      <select id="response-view" aria-label="Response view">${options(views,responseView)}</select>
      <div class="legend">${shown.map(s=>btn('legend','',
        `<i style="--line:${s.color}" class="${s.dash?'dashed':''}"></i><span>${temporal && !s.fn.impulse?'≈ ':''}${esc(s.name)}</span>`,
        'plain'+(hidden.has(s.id)?' off':''),`data-key="${s.id}" aria-pressed="${!hidden.has(s.id)}"`)).join('')}</div>
      <div class="plot-options">
        ${page==='eq'?`<select id="overlay" aria-label="Biquad response">${options({off:'Path only',selected:'Selected biquad',all:'All biquads'},overlay)}</select>`:''}
        ${guide?.before?`<select id="eq-stage" aria-label="EQ response">${options({full:'Full path',before:'Before crossover'},before?'before':'full')}</select>`:''}
        ${crossover?'':btn('design','','<i></i>Design','secondary'+(design?' accent':''),`aria-pressed="${design}" title="Overlay unrounded response"`)}
        ${plotScale(temporal,selectedScale)}
      </div>`
    let controls=temporal?`<select id="time-input" aria-label="Time graph input">
      ${options({auto:'Auto',trackpad:'Trackpad',mouse:'Mouse'},time.input)}</select>`:''
    if (measured) controls=`<label class="smoothing">Smoothing
      <select id="smoothing" aria-label="Measurement smoothing" title="Smooth measured and predicted magnitudes only">
        ${smoothingOptions(smoothing)}
      </select></label>`
    $('#plot-footer').innerHTML=controls+(crossover
      ? crossoverFooter(bank.xo,profile,temporal)
      : `<span>${help}</span>
      ${ci?`<select id="signal" aria-label="Test signal">${options(profile.signals,signal)}</select>`:''}`)
  }
  $('#empty-plot').hidden=!crossover || !!lines.length
  const filters=before?path.filters.filter(f=>!f.xo):path.filters
  const visible=lines.filter(s=>!hidden.has(s.id))
  if (measured && smoothing) {
    for (const s of visible) if (s.recordings) s.smoothed=smoothMagnitude(s.fn,smoothing)
  }
  if (temporal) time.update(visible,responseView,profile.rate,$('#time-span'))
  plot.update(visible,page==='eq'?filters:null,selected,pathColor(mod,ci),selectedScale,temporal?time:null)
}

function files() {
  return editor.current.assets.map((a,i)=>{
    if (a.m!==mi || a.c!==ci) return ''
    const kind=a.kind==='response'?`${a.points.length} points`:`${a.samples.length} ${a.kind==='fir'?'taps':'samples'} · ${a.rate} Hz`
    return `<div class="file">${icon('file')}
      <div><strong>${esc(a.name)}</strong><small>${kind} · ${a.kind==='fir'?'FIR preview only':esc(a.position)+(a.timed&&hasPhase(a)?' · Time aligned':' · No shared timing')}</small></div>
      ${a.kind==='fir' || asset!==a?'':`<label class="offset">Offset <input aria-label="Measurement offset in dB" type="number" step="any" value="${a.offset}" data-offset="${i}"> dB</label>`}
      ${btn('view-file','',asset===a?'Hide':'Show','secondary',`data-i="${i}"`)}
      ${tool('delete-file','trash','Remove data',`data-i="${i}"`,'danger')}</div>`
  }).join('')
}

function render() {
  usb.reconcile()
  configPreview=null
  closeMenu()
  const mod=editor.current.modules[mi]
  if (ci>activeCount(mod)) ci=1
  if (page==='crossover' && activeCount(mod)===1) page='eq'
  if (asset && (!editor.current.assets.includes(asset) || asset.c!==ci || asset.m!==mi)) loadAsset()
  document.documentElement.style.setProperty('--curve',pathColor(mod,ci))
  renderBar()
  route()
  const panel=$('#inspector')
  const ctx=snapshot()
  const scroll=$('.bank')?.scrollTop??0
  if (page==='eq') {
    panel.innerHTML=filterTable(ctx,selected,files())
    $('.bank').scrollTop=scroll
    reveal()
  } else if (page==='levels') panel.innerHTML=levels(ctx)
  else setupPanel(page,ctx,next=>{
    const scrollTop=$('#config .form-body').scrollTop
    if (next) {
      editor.commitPreview(next)
      if (page==='crossover') trackCrossover('crossover_apply',snapshot().bank.xo)
    }
    ci=ctx.ci
    loadAsset()
    render()
    if ($('#config')) $('#config .form-body').scrollTop=scrollTop
  },p=>{
    configPreview=p
    usb.edited(p)
    ci=Math.min(ctx.ci,activeCount(p.modules[mi]))
    if (asset?.c!==ci) loadAsset()
    draw(p)
  })
  usb.refreshView()
  draw()
}

new ResizeObserver(reveal).observe($('#inspector'))

function reveal() {
  const el=$('.band.selected')
  if (!el) return
  const body=$('.bank')
  const bounds=body.getBoundingClientRect(),box=el.getBoundingClientRect()
  if (box.top<bounds.top) body.scrollTop+=box.top-bounds.top
  else if (box.bottom>bounds.bottom) body.scrollTop+=box.bottom-bounds.bottom
}
function change(edit) {
  try { editor.edit(edit); render(); return true }
  catch(e) { render(); notify(e.message,true); return false }
}
function dirty() {
  usb.edited()
  $('.project-menu i').hidden=false
  $('[data-act=undo]').disabled=false
  $('[data-act=redo]').disabled=true
  document.title='• '+editor.current.name+' — DSP Operator'
}
function selectSlot(n,scroll=true) {
  selected=n
  hidden.delete('section')
  syncTable(snapshot(),selected,document.activeElement)
  if (scroll) reveal()
  draw()
}
function drag(step,f,patch) {
  if (step==='insert') {
    const {path,profile}=snapshot()
    const rows=slots(path.filters,sectionLimit(profile,ci))
    const n=rows[selected-1]?rows.indexOf(null)+1:selected
    if (!n) return notify('No free sections. Reset a filter to Unity first.',true)
    selected=n
    change(next=>{
      for (const [key,v] of Object.entries(patch)) editSlot(snapshot(next),n,key,v)
    })
    return
  }
  if (step==='select' || step==='start') {
    preview=null
    selectSlot(slots(snapshot().path.filters).findIndex(x=>x?.id===f.id)+1)
    return
  }
  if (step==='move' || step==='wheel') {
    try {
      const next=draft(editor.current)
      for (const [key,value] of Object.entries(patch)) setValue(next.presets[pi],f.id,key,value)
      if (step==='wheel') {
        const now=performance.now()
        const merge=lastWheel?.current===editor.current && now-lastWheel.time<400 && lastWheel.id===f.id
        editor.commit(next,merge)
        lastWheel={current:next,id:f.id,time:now}
        dirty()
        selectSlot(slots(snapshot().path.filters).findIndex(x=>x?.id===f.id)+1)
      } else {
        validate(next,false)
        preview=next
        syncTable(snapshot(next),selected)
        draw(next,false)
      }
    } catch (e) { notify(e.message,true) }
  } else {
    if (step==='end' && preview) editor.commitPreview(preview)
    preview=null
    render()
  }
}

function biquadDialog(n) {
  selectSlot(n)
  const {path,profile}=snapshot(), f=filterAt(path,n)
  const initial=f?designRow({...f,enabled:true},profile.rate):[1,0,0,0,0]
  const source=(values,format)=>values.map(v=>formatBiquad(v,format,values.length===1)).join('\n')
  const original=f && isLR4(f.type)?[initial,initial]:[initial]
  const form=modal(`Biquad · ${currentTitle()} · ${n}`,`
    ${biquadOptions(profile,path,n)}
    <label>Edit values or paste rows · one row per section
      <textarea name="rows" required spellcheck="false" rows="5">${source(original,'standard')}</textarea></label>
    <div class="preview" aria-live="polite"></div>`,()=>{
    editor.commit(build().next)
    render()
  },'Apply',()=>draw())
  const {rows,format}=form.elements
  const preview=form.querySelector('.preview'), error=form.querySelector('[role=alert]')
  let edited=false, fiveFormat='standard', input
  function build() {
    const parsed=parseBiquads(rows.value,fiveFormat)
    const next=draft(editor.current)
    setBiquads(snapshot(next),n,parsed.rows)
    return {next,parsed}
  }
  function refresh() {
    try {
      const {next,parsed}=build()
      validate(next,false)
      input=parsed.rows
      const count=input.length, {sosCount}=parsed
      format.value=sosCount===count?'sos':fiveFormat
      rows.rows=format.value==='sos'?6:5
      if (format.value==='sos') edited=false
      const dest=snapshot(next).path
      const row=driverFor(profile.id).dsp.compile(dest).rows[n-1]
      const state=filterAt(dest,n).enabled?'':' · Bypassed'
      const mixed=sosCount && sosCount<count?`${sosCount} of ${count} rows detected as SOS · `:''
      preview.innerHTML=`${mixed}${count===1?'':'Apply to '+n+'–'+(n+count-1)+' · '}Section ${n}${state} · Standard (${profile.coefficientFormat})
        <div class="words">${row.map((v,i)=>`<span>${['b0','b1','b2','a1','a2'][i]}</span><code>${v}</code>`).join('')}</div>`
      preview.hidden=false
      error.textContent=''
      draw(next)
    } catch (e) {
      input=null
      error.textContent=e.message
      preview.hidden=true
      draw()
    }
  }
  rows.oninput=()=>{ edited=true; refresh() }
  format.onchange=()=>{
    if (format.value!=='sos') fiveFormat=format.value
    // Keep pasted five-value text intact so the user can correct its signs.
    // A six-value row is unambiguous and can be displayed in any format.
    if (input && (!edited || format.value==='sos')) rows.value=source(input,format.value)
    refresh()
  }
  rows.focus()
  rows.select()
  refresh()
}

function linkDialog(id) {
  const {p,preset}=snapshot()
  const all=items(preset)
  const source=all.find(x=>x.target.id===id)
  const title=({m,c,index,target})=>`${esc(p.modules[m].name)} / ${esc(nameOf(p.modules[m],c))}${index?` / ${index} · ${types[target.type]}`:''}`
  const allowed=fields(source.target)
  const form=modal('Link parameters',`
    <p>${title(source)}</p>
    ${select('key',Object.fromEntries(allowed.map(k=>[k,names[k]])),allowed.find(k=>group(preset,id,k).length>1)??allowed[0],'Parameter')}
    <div id="targets"></div>
    <p>Checked paths take the source value and follow future edits in either direction. Unchecked paths keep their values. Clear all to unlink this source.</p>`,data=>{
    const ids=[id,...data.getAll('target')]
    editor.edit(next=>link(next.presets[pi],data.get('key'),ids))
    render()
  },'Apply links')
  const refresh=()=>{
    const k=form.elements.key.value
    const peers=group(preset,id,k)
    const format=t=>typeof t[k]==='boolean'?(t[k]?'Yes':'No'):`${t[k]} ${units[k]}`
    $('#targets').innerHTML=`<h3>Source · ${format(source.target)}</h3>`+
      all.filter(x=>x!==source && x.c<=activeCount(p.modules[x.m]) && !x.target.xo && fields(x.target).includes(k)).map(x=>{
        const linked=peers.includes(x.target.id)
        const busy=!linked && group(preset,x.target.id,k).length>1
        return `<label class="choice"><input type="checkbox" name="target" value="${x.target.id}"
          ${linked?'checked':''} ${busy?'disabled':''}>
          <span>${title(x)}</span><small>${busy?'Linked elsewhere':format(x.target)}</small></label>`
      }).join('')
  }
  form.elements.key.onchange=refresh
  refresh()
}

function newProject() {
  modal('New project',`
    ${field('name','Untitled system','Project name')}
    ${select('count',{1:'Single module',2:'Stereo pair'},2,defaultProfile.name)}
    ${select('outputs',defaultProfile.families,defaultProfile.defaultOutputs,'Module family')}
    ${select('example',{blank:'Manual · flat response',example:'Example EQ and available crossovers'},'blank','Starting point')}
    ${editor.saved!==editor.current?'<p class="warning">Creating this project will discard unsaved changes.</p>':''}`,
    data=>{
      const project=createProject({name:data.get('name').trim(),outputs:+data.get('outputs'),count:+data.get('count'),example:data.get('example')==='example'})
      reset(project)
      editor.saved=null
      renderBar()
    },'Create project')
}

function presetDialog(action) {
  const {p,preset}=snapshot()
  const other=Object.fromEntries(p.presets.map((x,i)=>[i,`${i+1} · ${x.name}`]).filter(([i])=>i!==pi))
  if (action==='rename') {
    modal('Rename preset',field('name',preset.name,'Preset name'),data=>{
      editor.edit(next=>next.presets[pi].name=data.get('name').trim())
      render()
    },'Rename')
  } else if (action==='compare') {
    modal('Compare presets',
      select('ref',{'-1':'No comparison',...other},compare,'Overlay this preset on the selected path')+
      '<p>The dashed line includes common EQ, output gain, polarity and delay.</p>',data=>{
        compare=+data.get('ref')
        hidden.delete('compare')
        render()
      })
  } else {
    modal('Duplicate preset',select('slot',other,Object.keys(other)[0],'Replace preset')+
      field('name',preset.name.slice(0,59)+' copy','Name for the copy')+
      `<p>Copy all paths and links from <strong>${esc(preset.name)}</strong> to the selected slot across the project.</p>`,data=>{
      const slot=+data.get('slot')
      editor.edit(next=>next.presets[slot]={...structuredClone(preset),name:data.get('name').trim()})
      switchPreset(slot)
    },'Replace preset')
  }
}


function switchPreset(i) {
  pi=i
  compare=-1
  selected=1
  render()
}
function initialModule(p,id) {
  const index=p.modules.findIndex(m=>m.id===id)
  if (index!==-1) return index
  const assigned=p.modules.filter(m=>m.system.serial)
  return assigned.length===1?p.modules.indexOf(assigned[0]):0
}
function reset(p) {
  editor.reset(p)
  storage.clear()
  showProject()
}
function showProject() {
  beforeSplit=false
  usb.close()
  pi=0
  mi=initialModule(editor.current)
  ci=selected=1
  compare=-1
  asset=null
  page='eq'
  loadAsset()
  signal='eq'
  hidden=new Set(['sum'])
  render()
}

function closeMenu() {
  $('#types').hidden=true
  $('.type[aria-expanded=true]')?.setAttribute('aria-expanded','false')
}

function openAutoEQ() {
  const ctx=snapshot()
  autoPanel(ctx,asset,plot,beforeSplit,(next,slot)=>{
    if (next) {
      if (editor.current!==ctx.p) {
        render()
        return notify('Project changed. Run Auto EQ again.',true)
      }
      editor.commitPreview(next)
      if (slot!=null) track('auto_eq_apply')
      selected=slot??selected
      hidden.delete('predicted')
      hidden.delete('target')
    }
    render()
  })
}

function activate(action,b) {
  const {p,path,bank}=snapshot()
  const {id,key}=b.dataset,i=Number(b.dataset.i),n=Number(b.dataset.n)
  switch(action) {
    case 'device': case 'monitor': case 'sync': case 'mute':
    case 'usb-setup': case 'send-edits': case 'usb-disconnect': case 'usb-refresh': case 'usb-log':
      usb.action(action,b)
      break
    case 'eq-toggle':
      change(next=>snapshot(next).path.bypass=!path.bypass)
      break
    case 'menu-module':
      $('.module-items').hidden=false
      b.setAttribute('aria-expanded','true')
      break
    case 'add-module': case 'clone-module': case 'rename-module': case 'copy-module': case 'remove-module':
      moduleDialog(action,editor,mi,pi,j=>{ usb.editorView(); selectModule(j) })
      break
    case 'menu-project': $('.dropdown').hidden=!$('.dropdown').hidden; break
    case 'settings':
      modal('Rename project',field('name',p.name,'Project name'),data=>{
        editor.edit(next=>next.name=data.get('name').trim())
        render()
      },'Rename')
      break
    case 'new': newProject(); break
    case 'open': storage.open(); break
    case 'save': case 'save-as': storage.save(action==='save-as'); break
    case 'undo': case 'redo': {
      const current=p.modules[mi].id
      editor[action]()
      const index=editor.current.modules.findIndex(m=>m.id===current)
      selectModule(index<0?Math.min(mi,editor.current.modules.length-1):index)
      break
    }
    case 'preset': switchPreset(i); break
    case 'rename': case 'compare': case 'duplicate': presetDialog(action); break
    case 'module': usb.editorView(); selectModule(i); break
    case 'monitor-config':
      usb.editorView()
      page='system'
      selectModule(p.modules.findIndex(m=>m.id===b.closest('[data-module]').dataset.module))
      break
    case 'fixed': case 'panel':
      usb.editorView()
      page=action==='fixed'?'crossover':b.dataset.page
      if (page==='crossover') trackCrossover('crossover_open',bank.xo)
      beforeSplit=false
      if (!ci) ci=1
      render()
      break
    case 'focus-path': case 'path':
      usb.editorView()
      ci=+b.dataset.c
      if (action==='path') page='eq'
      beforeSplit=false
      selected=1
      loadAsset()
      hidden=new Set(['sum'])
      render()
      break
    case 'legend':
      if (hidden.has(key)) hidden.delete(key)
      else if ($$('.legend button:not(.off)').length>1) hidden.add(key)
      draw()
      break
    case 'design': design=!design; draw(); break
    case 'links': linkDialog(id); break
    case 'invert':
      change(next=>setValue(next.presets[pi],id,'inverted',!bank.paths.find(x=>x.id===id).inverted))
      break
    case 'select': selectSlot(n); break
    case 'filter-link': selectSlot(n); linkDialog(filterAt(path,n).id); break
    case 'type': selectSlot(n); typeMenu(b,snapshot()); break
    case 'biquad': biquadDialog(n); break
    case 'choose': case 'enable':
      if (b.dataset.value==='BQ') { biquadDialog(n); break }
      selected=n
      change(next=>action==='choose'?editSlot(snapshot(next),n,'type',b.dataset.value):
        editSlot(snapshot(next),n,'enabled',!filterAt(path,n)?.enabled))
      break
    case 'view-file':
      asset=asset===p.assets[i]?null:p.assets[i]
      for (const k of ['data','predicted','acoustic']) hidden.delete(k)
      $('#files').innerHTML=files()
      draw()
      break
    case 'delete-file': change(next=>next.assets.splice(i,1)); break
    case 'auto-eq': case 'import': case 'export': {
      const measure=action==='auto-eq'
      if (measure && asset && asset.kind!=='fir') return openAutoEQ()
      exchangeDialog(action,{editor,mi,ci,pi,path,title:fileName(),measure},a=>{
        if (a) { asset=a; hidden.delete('data'); hidden.delete('predicted') }
        render()
        if (measure) openAutoEQ()
      })
      break
    }
  }
}

const pending=()=>$('#config,#auto-eq')?.dataset.dirty
const previewActions=new Set(['legend','design','menu-project','menu-module','revert',
  'monitor','mute','usb-disconnect','usb-refresh','usb-log','usb-apply','usb-preset','usb-reset'])
function run(action,b) {
  if (action==='send-edits' && $('#config')?.dataset.dirty) {
    if ($('#config .commit .primary').disabled) return notify('Check the highlighted values.',true)
    $('#config').requestSubmit()
  }
  if (pending() && !previewActions.has(action)) {
    notify('Apply or discard the preview first.',true)
    return
  }
  activate(action,b)
}
document.addEventListener('click',e=>{
  if (e.target.closest('dialog')) return
  const b=e.target.closest('[data-act]')
  const already=b?.getAttribute('aria-expanded')==='true'
  closeMenu()
  $('.module-items').hidden=true
  $('[data-act=menu-module]').setAttribute('aria-expanded','false')
  if (b?.dataset.act!=='menu-project') $('.dropdown').hidden=true
  if (b && !already) run(b.dataset.act,b)
  else if (!b && e.target.closest('.band')) selectSlot(+e.target.closest('.band').dataset.row,false)
})
document.addEventListener('focusin',e=>{
  if (e.target.matches('.band input')) selectSlot(+e.target.dataset.n,false)
})
window.addEventListener('resize',closeMenu)
document.addEventListener('scroll',e=>{ if (e.target!==$('#types')) closeMenu() },true)

function numberEdit(input,commit) {
  const {key,id,n}=input.dataset
  const next=draft(editor.current)
  const ctx=snapshot(next),v=input.valueAsNumber
  try {
    if (n) editSlot(ctx,+n,key,v)
    else setValue(ctx.preset,id,key,v)
    if (commit) { editor.commit(next); dirty() }
    else { validate(next,false); usb.edited(next) }
    if (page==='levels') syncLevels(ctx,commit?null:input)
    else if (commit) syncTable(ctx,selected)
    draw(next,!!n && !commit && !filterAt(snapshot().path,+n))
  } catch(e) {
    usb.edited()
    if (!commit) return
    notify(e.message,true)
    if (page==='levels') syncLevels(snapshot())
    else syncTable(snapshot(),selected)
    draw()
  }
}
document.addEventListener('input',e=>{
  if (e.target.matches('.number input')) numberEdit(e.target,false)
})
document.addEventListener('change',e=>{
  const input=e.target
  if (input.matches('.number input')) return numberEdit(input,true)
  if (input.matches('[data-offset]')) {
    const offset=input.valueAsNumber,i=+input.dataset.offset
    if (!Number.isFinite(offset)) { input.value=asset.offset; return }
    if (offset===asset.offset) return
    editor.edit(p=>p.assets[i]={...p.assets[i],offset})
    asset=editor.current.assets[i]
    dirty()
  }
  else if (input.id==='overlay') { overlay=input.value; hidden.delete('section') }
  else if (input.id==='eq-stage') {
    beforeSplit=input.value==='before'
    for (const id of ['target','eqBefore','predicted']) hidden.delete(id)
  }
  else if (input.id==='response-view') responseView=input.value
  else if (input.id==='smoothing') smoothing=+input.value
  else if (input.id==='time-input') {
    time.input=input.value
    time.cancelGesture()
    try { localStorage.setItem(inputKey,time.input) } catch { /* session only */ }
  }
  else if (input.id==='time-span') time.reset(+input.value)
  else if (input.id==='scale') {
    if (page==='crossover') crossoverScale=+input.value
    else scale=+input.value
  }
  else if (input.id==='signal') signal=input.value
  else return
  draw()
})
document.addEventListener('keydown',e=>{
  if ($('#dialog').open) return
  if (!$('#types').hidden) {
    const choices=[...$$('#types button:enabled')]
    const ix=choices.indexOf(document.activeElement)
    if (['ArrowDown','ArrowUp','Home','End'].includes(e.key)) {
      e.preventDefault()
      const i=e.key==='Home'?0:e.key==='End'?choices.length-1:ix+(e.key==='ArrowDown'?1:-1)
      choices[(i+choices.length)%choices.length].focus()
      return
    }
    if (e.key==='Escape') $('.type[aria-expanded=true]')?.focus()
    if (e.key==='Escape' || e.key==='Tab') closeMenu()
  }
  const k=e.key.toLowerCase(),shortcut=e.ctrlKey||e.metaKey
  if (shortcut && ['s','o'].includes(k)) {
    e.preventDefault()
    e.target.blur()
    run(k==='s'?(e.shiftKey?'save-as':'save'):'open')
    return
  }
  if (e.key==='Escape') {
    if ($('#auto-eq')) return render()
    for (const menu of $$('.dropdown')) menu.hidden=true
    $('[data-act=menu-module]').setAttribute('aria-expanded','false')
  }
  if (e.target.matches('input,select')) {
    if (e.key==='Enter' && e.target.closest('.number,.offset')) e.target.blur()
    return
  }
  if (shortcut && ['z','y'].includes(k)) {
    e.preventDefault()
    run(k==='y'||e.shiftKey?'redo':'undo')
  }
})
window.addEventListener('beforeunload',e=>{
  if (pending() || editor.current!==editor.saved || usb.unverified()) {
    e.preventDefault()
    e.returnValue=true
  }
})
window.addEventListener('pagehide',e=>{
  storage.remember({module:editor.current.modules[mi].id,pi,ci,page,connections:usb.connections()})
  usb.close(e)
})
window.addEventListener('pageshow',e=>{ if (e.persisted) render() })
const view=performance.getEntriesByType('navigation')[0]?.type==='reload' && storage.restore()
if (view) {
  const p=editor.current
  mi=initialModule(p,view.module)
  if (Number.isInteger(view.pi) && p.presets[view.pi]) pi=view.pi
  if (Number.isInteger(view.ci) && view.ci>=0 && view.ci<=activeCount(p.modules[mi])) ci=view.ci
  if (view.page==='levels' || hasPanel(profileFor(p.modules[mi]),view.page)) page=view.page
  loadAsset()
}
render()
if (view?.connections?.length) void usb.reconnect(view.connections)
