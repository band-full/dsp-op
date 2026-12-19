import test from 'node:test'
import assert from 'node:assert/strict'
import profile from '../src/profiles/fusion.mjs'
import { Editor, createProject, applyCrossover, readProject, newFilter, link, setOutputs, validate } from '../src/project.mjs'
import { acousticBands, beforeCrossover, newCrossover, components, splitDeviation } from '../src/crossover.mjs'
import { magnitude, scaledResponse, stepResponse, sum, slots, sections } from '../src/dsp.mjs'
import { compile, transfer, designBank, limiter as limiterMath, editLimiter, mixWord, coefficientWord, coefficientValue } from '../src/drivers/fusion.mjs'
import { limiter } from '../src/limiter.mjs'
import { system, input as inputPanel } from '../src/settings.mjs'
import { editSlot, setBiquads } from '../src/bank.mjs'
import { position, adjustment, plotGrid, smoothMagnitude } from '../src/plot.mjs'
import { TimePlot } from '../src/time-plot.mjs'
import { routeGain, activeCount, activeNames, outputOrder } from '../src/routing.mjs'
import { storeProject, browserProjects, writeProject, rememberTab, restoredTab } from '../src/storage.mjs'
import { measurement } from '../src/exchange.mjs'

const near=(v,w,err=.001)=>assert.ok(Math.abs(v-w)<err,`${v} expected ${w}`)
const blank=()=>createProject()
const bank=(p,m=0)=>p.presets[0].banks[m]
const ctx=(p,ci=1)=>({profile,preset:p.presets[0],ci,path:bank(p).paths[ci]})

test('the selected module supplies its Config and Input rules across presets',()=>{
  const p=blank(),mod=p.modules[0]
  Object.assign(mod.system,{oem:true,stereo:true})
  const ctx={p,mod,profile,bank:bank(p),mi:0,pi:0}
  const input=inputPanel(ctx)
  assert.match(input.body,/User mixer/)
  input.apply(p,new URLSearchParams({input1:'Digital',offset1:'-1.23',lockVolume1:'on',adcDigitalOut1:'on',
    source:'User mixer',l0:'.1',r0:'.9',l1:'0',r1:'1'}))
  assert.equal(routeGain(mod,bank(p),1,'left',false),.1)
  assert.equal(routeGain(mod,bank(p),1,'left'),25/256)
  p.presets[1].banks[0].source='User mixer'
  const next=structuredClone(p)
  system(ctx).apply(next,new URLSearchParams({
    native:'1',channels:'2',module:mod.name,serial:'',startup:'-40',standby:'20',detect:'on',
    linkRole:'1',detectOn:'0',detectOff:'2',dacFilter:'4',dacSound:'1',dacNoise:'7',
  }))
  const saved=readProject(JSON.stringify(next))
  const {volumeOffset,lockVolume,lockSource,adcDigitalOut}=bank(saved)
  assert.deepEqual([volumeOffset,lockVolume,lockSource,adcDigitalOut],[-1.23,true,false,true])
  assert.equal(saved.presets[1].banks[0].volumeOffset,0)
  const s=saved.modules[0].system
  assert.deepEqual([s.linkRole,s.detectOn,s.detectOff,s.dacFilter,s.dacSound,s.dacNoise],[1,0,2,4,1,7])
  assert.deepEqual(saved.presets.slice(0,2).map(pr=>pr.banks[0].source),['L + R','L + R'])
  assert.deepEqual(bank(saved).mix[0],[.1,.9])
  assert.equal(bank(p).source,'User mixer')
  assert.deepEqual(bank(saved,1),bank(p,1))
})

test('raw coefficients survive trim, inversion, bypass, project reload and undo',()=>{
  const editor=new Editor(blank())
  const stored=n=>Math.round(n*2**24)/2**24
  const input=[.25000003,-.333333333,.0711,.41,-.16]
  const path=()=>ctx(editor.current).path
  const rows=()=>compile(path()).rows
  const factor=-(10**(6/20))
  editor.edit(p=>{
    setBiquads(ctx(p),1,[input,input])
    Object.assign(ctx(p).path,{trim:6,inverted:true})
  })
  const design=input.map((x,i)=>i<3?x*factor:x)
  assert.deepEqual(designBank(path()).rows,[design,input])
  assert.deepEqual(rows(),[design.map(stored),input.map(stored)])
  assert.deepEqual(path().filters[0].coefficients,input)
  assert.notEqual(stored(factor*input[0]),stored(factor*stored(input[0])))
  assert.deepEqual(readProject(JSON.stringify(editor.current)),editor.current)
  editor.edit(p=>editSlot(ctx(p),1,'enabled',false))
  assert.equal(rows()[0][0],stored(factor))
  assert.ok(rows()[0].slice(1).every(v=>v===0))
  assert.deepEqual(path().filters[0].coefficients,input)
  assert.throws(()=>editor.edit(p=>ctx(p).path.filters[0].coefficients=[1,0,0,1.1,0]),/Unstable/)
  assert.throws(()=>editor.edit(p=>ctx(p).path.filters[0].coefficients=[1,0,0,0]),/five/)
  editor.edit(p=>editSlot(ctx(p),1,'type','unity'))
  assert.equal(rows()[0][0],stored(factor))
  assert.deepEqual(rows()[1],input.map(stored))
  editor.undo()
  editor.undo()
  assert.deepEqual(rows(),[design.map(stored),input.map(stored)])
})

test('pasting replaces only the selected filter and keeps compatible links',()=>{
  const editor=new Editor(createProject({example:true}))
  const row=[1,0,0,.2,-.25]
  const before=editor.current
  for (const [slot,values] of [[1,[row,row]],[13,[row,row]],[14,[row]],[15,[row]]])
    assert.throws(()=>editor.edit(p=>setBiquads(ctx(p),slot,values)),/occupied|editable/)
  assert.throws(()=>editor.edit(p=>setBiquads(ctx(p,0),9,[row,row])),/ends at/)
  assert.equal(before,editor.current)
  const ids=before.presets[0].banks.map(b=>b.paths[1].filters[1].id)
  editor.edit(p=>{
    for (const field of ['frequency','gain','q','enabled']) link(p.presets[0],field,ids)
    setBiquads(ctx(p),2,[row])
  })
  const {path,preset}=ctx(editor.current)
  assert.equal(path.filters[1].id,ids[0])
  assert.equal(path.filters[1].frequency,undefined)
  assert.deepEqual(preset.links.filter(l=>l.ids.includes(ids[0])).map(l=>l.field),['enabled'])
  editor.edit(p=>editSlot(ctx(p),2,'type','HP'))
  assert.equal(ctx(editor.current).path.filters[1].coefficients,undefined)
  assert.equal(ctx(editor.current).path.filters[1].type,'HP')
})

test('converting a manual LR4 to two direct rows preserves its response and second slot',()=>{
  const p=blank()
  editSlot(ctx(p),4,'type','LP4')
  const before=designBank(ctx(p).path).rows
  setBiquads(ctx(p),4,before.slice(3))
  assert.deepEqual(designBank(ctx(p).path).rows,before)
  assert.deepEqual(ctx(p).path.filters.map(f=>f.slot),[4,5])
  validate(p)
})

test('slot edits, unity reset and overflow are checked on the same draft as linked edits',()=>{
  const e=new Editor(blank())
  const edit=(...args)=>e.edit(p=>editSlot(ctx(p),...args))
  edit(15,'gain',5)
  edit(5,'frequency',150)
  edit(4,'type','HP')
  const original=e.current
  assert.throws(()=>edit(4,'type','LP4'),/occupied/)
  assert.throws(()=>edit(15,'type','HP4'),/15 sections/)
  assert.equal(e.current,original)
  edit(5,'type','unity')
  edit(4,'type','LP4')
  const {path}=ctx(e.current)
  assert.equal(slots(path.filters,profile.channel)[3],slots(path.filters,profile.channel)[4])
  assert.equal(slots(path.filters,profile.channel)[14].gain,5)
  assert.equal(sections(path.filters),3)
  const {rows}=compile(path)
  assert.equal(rows.length,15)
  assert.deepEqual(rows[1],[1,0,0,0,0])
  assert.deepEqual(rows[3],rows[4])
  assert.deepEqual(rows[5],[1,0,0,0,0])
  assert.deepEqual(readProject(JSON.stringify(e.current)),e.current)
  assert.throws(()=>e.edit(p=>editSlot(ctx(p,0),10,'type','PK')))
})

test('fixed edges are protected across links, bypass, reset, type changes and project loading',()=>{
  const e=new Editor(createProject({example:true}))
  const original=e.current
  const filters=ctx(original).path.filters
  const locked=filters.at(-1)
  for (const [k,v] of [['type','unity'],['type','PK'],['enabled',false],['frequency',2100]])
    assert.throws(()=>e.edit(p=>editSlot(ctx(p),14,k,v)),/fixed/)
  assert.throws(()=>e.edit(p=>link(p.presets[0],'frequency',[filters[0].id,locked.id])),/fixed/)
  assert.throws(()=>e.edit(p=>ctx(p).path.filters.at(-1).slot=13),/Fixed/)
  assert.equal(e.current,original)
  e.edit(p=>applyCrossover(p,0,[0],null))
  assert.equal(ctx(e.current).path.filters.length,4)
  assert.equal(e.current.presets[0].links[0].ids.length,2)
  assert.ok(bank(e.current,1).xo)
  e.undo()
  assert.equal(e.current,original)
})

test('all families start with manual splits and only Config can enable outputs',()=>{
  for (const outputs of [1,2,3]) {
    const p=createProject({outputs})
    assert.equal(activeCount(p.modules[0]),outputs)
    assert.equal(p.modules[0].system.native,outputs)
    assert.deepEqual(p.modules[0].outputs,Array(outputs).fill(''))
    for (const preset of p.presets) for (const b of preset.banks) {
      assert.equal(b.paths.length,outputs+1)
      assert.equal(b.xo,undefined)
      assert.ok(b.paths.every(x=>!x.filters.length))
    }
    const before=structuredClone(p)
    const wrong=newCrossover(outputs===2?[200,2200]:[200])
    assert.throws(()=>applyCrossover(p,0,[0,1],wrong),/Config/)
    assert.deepEqual(p,before)
    validate(p)
  }
  for (const values of [[0],[200,200],[2000,300],[100,200,300],[]])
    assert.throws(()=>components(newCrossover(values),profile))
})

test('xx1 can add two outputs, with names derived from count and overrides tied to physical paths',()=>{
  const p=createProject({outputs:1})
  const m=p.modules[0]
  assert.deepEqual(activeNames(m),['Woofer'])
  setOutputs(p,0,1,2)
  assert.deepEqual(activeNames(m),['Woofer','Tweeter'])
  const second=bank(p).paths[2]
  second.delay=1
  applyCrossover(p,0,[0],newCrossover([200]))
  setOutputs(p,0,1,3)
  assert.deepEqual(activeNames(m),['Woofer','Midrange','Tweeter'])
  assert.equal(bank(p).paths[2],second)
  assert.equal(bank(p).xo.edges[1],null)
  m.outputs[1]='Horn'
  m.outputs[2]='Ribbon'
  setOutputs(p,0,1,2)
  assert.deepEqual(activeNames(m),['Woofer','Horn'])
  setOutputs(p,0,1,3)
  assert.deepEqual(activeNames(m),['Woofer','Horn','Ribbon'])
  assert.deepEqual(readProject(JSON.stringify(p)),p)
  setOutputs(p,0,1,1)
  assert.ok(!bank(p).xo)
  assert.ok(bank(p).paths.every(x=>x.filters.length===0))
  assert.equal(bank(p).paths[2].delay,1)
  assert.throws(()=>setOutputs(p,0,2,1))
  validate(p)
})

test('stereo LR4 defaults to one fixed BW2 for HP and a full pair for LP',()=>{
  const e=new Editor(createProject({example:true}))
  const plan=newCrossover([200,2200])
  e.edit(p=>{
    for (const i of [0,1]) setOutputs(p,i,2,3)
    applyCrossover(p,0,[0,1],plan)
  })
  for (const [i,m] of e.current.modules.entries()) {
    assert.equal(activeCount(m),3)
    assert.deepEqual(activeNames(m),['Woofer','Midrange','Tweeter'])
    assert.ok(e.current.presets.every(pr=>pr.banks[i].paths.length===4))
    const [_,lo,mid,hi]=bank(e.current,i).paths
    const fixed=path=>path.filters.filter(f=>f.xo).map(f=>[f.type,f.frequency,f.slot])
    assert.deepEqual(fixed(mid),[['HP',200,13],['LP4',2200,14]])
    assert.deepEqual(fixed(lo),[['LP4',200,12],['LP4',2200,14]])
    assert.deepEqual(fixed(hi),[['AP',200,14],['HP',2200,15]])
    assert.equal(lo.filters[1].frequency,78)
  }
  assert.deepEqual(e.current.presets[0].links.map(l=>l.ids.length),[6,6])
  e.edit(p=>setOutputs(p,0,2,2))
  assert.equal(bank(e.current).paths[2].filters.at(-1).slot,15)
  assert.deepEqual(e.current.presets[0].links.map(l=>l.ids.length),[5,3])
  e.undo()
  assert.equal(activeCount(e.current.modules[0]),3)
  e.undo()
  assert.equal(activeCount(e.current.modules[1]),2)
})

test('clearing one boundary releases only its fixed sections and leaves manual filters intact',()=>{
  const p=createProject({outputs:3})
  editSlot(ctx(p,2),9,'gain',-2)
  const manual=structuredClone(bank(p).paths[2].filters[0])
  applyCrossover(p,0,[0],newCrossover([200,2200]))
  applyCrossover(p,0,[0],newCrossover([null,2200]))
  const [_,lo,mid,hi]=bank(p).paths
  assert.equal(lo.filters.length,0)
  assert.deepEqual(mid.filters[0],manual)
  assert.equal(mid.filters[1].slot,14)
  assert.equal(hi.filters[0].slot,15)
  applyCrossover(p,0,[0],newCrossover([200,null]))
  assert.equal(mid.filters[1].type,'HP')
  assert.equal(mid.filters[1].slot,15)
  assert.equal(hi.filters.length,0)
  applyCrossover(p,0,[0],newCrossover([null,null]))
  assert.equal(bank(p).xo,undefined)
  assert.deepEqual(mid.filters,[manual])
  validate(p)
})

test('occupied last slots block the pair even with plenty of space at the front',()=>{
  const p=blank()
  bank(p,1).paths[2].filters=[{...newFilter(),slot:15,enabled:false}]
  const original=structuredClone(p)
  assert.throws(()=>applyCrossover(p,0,[0,1],newCrossover([1800])),/Right speaker.*Tweeter.*15/)
  assert.deepEqual(p,original)
  setOutputs(p,1,2,3)
  assert.throws(()=>applyCrossover(p,0,[0,1],newCrossover([1800])),/Config/)
  assert.equal(bank(p).xo,undefined)
})

test('switching the extra high-pass to low-pass checks both speakers before replacing any sections',()=>{
  const p=createProject({outputs:3})
  bank(p,1).paths[1].filters=[{...newFilter(),slot:12}]
  applyCrossover(p,0,[0,1],newCrossover([800,2000],'HP'))
  const original=structuredClone(p)
  assert.throws(()=>applyCrossover(p,0,[0,1],newCrossover([800,2000],'LP')),/Right speaker.*Woofer.*12/)
  assert.deepEqual(p,original)
})

test('the assisted driver plus EQ reaches BW2 before the fixed stage, then sums as LR4',()=>{
  const p=blank()
  const plan=newCrossover([2000])
  plan.edges[0].low=true
  plan.edges[0].high=false
  applyCrossover(p,0,[0],plan)
  const b=bank(validate(p))
  const [guide,other]=acousticBands(b.xo,profile)
  const beforePaths=beforeCrossover(b,1)
  const [common,lo,hi]=b.paths
  assert.equal(sections(lo.filters),1)
  assert.equal(sections(hi.filters),2)
  assert.equal(other.before,null)
  near(magnitude(guide.before(2000)),-3.0103)
  near(magnitude(guide.final(2000)),-6.0206)
  const driver={kind:'response',offset:0,points:[[1900,-3.0103,-90],[2100,-3.0103,-90]]}
  const before=measurement(driver,beforePaths,profile)
  const after=measurement(driver,[common,lo],profile)
  near(magnitude(before(2000)),-3.0103)
  near(magnitude(after(2000)),-6.0206)
  near(magnitude(sum([after,transfer([hi])])(2000)),0)
  const captured={...driver,baseline:[common,lo],points:[[1900,-6.0206,-180],[2100,-6.0206,-180]]}
  near(magnitude(measurement(captured,beforePaths,profile)(2000)),-3.0103)
})

test('external sub sets a natural BW2 target or completes LR4 with one fixed high-pass',()=>{
  const p=blank(),plan=newCrossover([null])
  plan.sub={mode:'target',hz:80}
  applyCrossover(p,0,[0],plan)
  const b=bank(validate(p))
  const [natural]=acousticBands(b.xo,profile)
  near(magnitude(natural.before(80)),-3.0103)
  near(magnitude(natural.final(80)),-3.0103)
  assert.ok(b.paths.every(path=>!path.filters.length))
  plan.sub.mode='assist'
  applyCrossover(p,0,[0],plan)
  const [lr4]=acousticBands(b.xo,profile)
  near(magnitude(lr4.before(80)),-3.0103)
  near(magnitude(lr4.final(80)),-6.0206)
  assert.deepEqual(b.paths[1].filters.map(f=>[f.type,f.slot]),[['HP',15]])
  plan.edges=newCrossover([2000]).edges
  applyCrossover(p,0,[0],plan)
  assert.deepEqual(b.paths[1].filters.map(f=>[f.type,f.slot]),[['HP',13],['LP4',14]])
  assert.deepEqual(readProject(JSON.stringify(p)),p)
})

for (const mode of ['LP','HP']) test(`800 / 2000 Hz with extra ${mode} sums flat and ignores project EQ and levels`,()=>{
  const p=createProject({outputs:3,count:1})
  const plan=newCrossover([800,2000],mode)
  applyCrossover(p,0,[0],plan)
  const b=bank(p)
  const targetsByBand=acousticBands(b.xo,profile).map(band=>band.final)
  const acoustic=sum(targetsByBand)
  const impulse=acoustic.impulse(.01).samples
  const allPass=transfer([{filters:[800,2000].map(hz=>newFilter('AP',hz,0,Math.SQRT1_2))}],designBank)
  const reference=allPass.impulse(.01).samples
  near(impulse[0],.76691,.00001)
  near(Math.max(...impulse.map((x,i)=>Math.abs(x-reference[i]))),0,1e-12)
  near(stepResponse(impulse).at(-1),1,1e-10)
  for (const [i,fn] of targetsByBand.entries())
    near(stepResponse(fn.impulse(.01).samples).at(-1),i===0?1:0,1e-10)
  const natural=hz=>({filters:[newFilter('HP',hz,0,Math.SQRT1_2)]})
  const [,low,mid,high]=b.paths
  assert.equal(splitDeviation(b.xo,profile),null)
  assert.deepEqual([low,mid,high].map(p=>sections(p.filters)),mode==='LP'?[4,3,2]:[3,3,3])
  const actual=sum([transfer([low]),transfer([natural(800),mid]),transfer([natural(2000),high])])
  for (const hz of [20,100,800,1265,2000,6000,20000]) {
    near(magnitude(acoustic(hz)),0)
    near(magnitude(actual(hz)),0,.002)
  }
  plan.edges[0].high=false
  plan.edges[1].high=false
  applyCrossover(p,0,[0],plan)
  near(magnitude(sum([low,mid,high].map(path=>transfer([path])))(1265)),0,.002)
  b.paths[0].filters.push(newFilter('PK',1265,10))
  low.filters.push({...newFilter('PK',800,-6),slot:1})
  Object.assign(mid,{delay:2,inverted:true,trim:-10})
  const targets=sum(acousticBands(bank(validate(p)).xo,profile).map(band=>band.final))
  for (const hz of [800,1265,2000]) assert.deepEqual(targets(hz),acoustic(hz))
  assert.deepEqual(targets.impulse(.01).samples,impulse)
})

test('time response includes signed routing, polarity and the compiled delay on a common sample clock',()=>{
  const direct=transfer([{filters:[]}])
  const path={filters:[],delay:1,inverted:true}
  const delayed=transfer([path])
  near(transfer([path],designBank).impulse(.002).origin,-93.75)
  const result=sum([scaledResponse(direct,-.25),scaledResponse(delayed,.5)])
  const {samples,origin}=result.impulse(.002)
  assert.equal(origin,0)
  assert.equal(samples[0],-.25)
  assert.equal(samples[94],-.5)
  const step=stepResponse(samples)
  assert.equal(step[93],-.25)
  assert.equal(step[94],-.75)
  assert.equal(step.at(-1),result(0)[0])
})

test('uncorrected LR4 retains only the adjacent filters and reports deviation independently of the external sub',()=>{
  const p=createProject({outputs:3})
  const plan=newCrossover([800,2000],'none')
  applyCrossover(p,0,[0,1],newCrossover([800,2000]))
  applyCrossover(p,0,[0,1],plan)
  const saved=readProject(JSON.stringify(p))
  for (const b of saved.presets[0].banks) {
    assert.equal(b.xo.correction,'none')
    assert.deepEqual(b.paths.slice(1).map(path=>path.filters.map(f=>[f.type,f.slot])),
      [[['LP4',14]],[['HP',13],['LP4',14]],[['HP',15]]])
  }
  assert.deepEqual(saved.presets[0].links.map(l=>l.ids.length),[4,4])
  const peak=splitDeviation(plan,profile)
  near(peak.db,-3.881632,.000001)
  near(peak.hz,1265.252,.01)
  assert.equal(peak.warning,true)
  const wide=newCrossover([200,2200],'none')
  wide.sub={mode:'target',hz:80}
  const small=splitDeviation(wide,profile)
  near(small.db,-.096723,.000001)
  assert.equal(small.warning,false)
  // Both would display as 0.500 dB if rounded before comparison.
  assert.equal(splitDeviation(newCrossover([400,2085],'none'),profile).warning,true)
  assert.equal(splitDeviation(newCrossover([400,2086],'none'),profile).warning,false)
})

test('subwoofer on CH3 rotates the split order without moving physical paths or their manual EQ',()=>{
  const p=blank(),m=p.modules[0],b=bank(p)
  const manual=editSlot(ctx(p,1),2,'gain',-1)
  applyCrossover(p,0,[0,1],newCrossover([2000]))
  setOutputs(p,0,2,3,true)
  assert.deepEqual(activeNames(m),['Woofer','Tweeter','Subwoofer'])
  assert.deepEqual(outputOrder(m),[3,1,2])
  assert.deepEqual(b.xo.edges.map(e=>e?.hz),[undefined,2000])
  m.outputs[2]='Line'
  applyCrossover(p,0,[0],newCrossover([80,2000],'HP'))
  const fixed=c=>b.paths[c].filters.filter(f=>f.xo).map(f=>[f.type,f.frequency])
  assert.deepEqual(fixed(3),[['LP4',80],['AP',2000]])
  assert.deepEqual(fixed(1),[['HP',80],['LP4',2000]])
  assert.deepEqual(fixed(2),[['HP4',80],['HP',2000]])
  assert.equal(acousticBands(b.xo,profile,outputOrder(m))[0].channel,3)
  const pair=readProject(JSON.stringify(p))
  assert.deepEqual(pair,p)
  setOutputs(pair,0,2,2)
  assert.deepEqual(bank(pair).xo.edges.map(e=>e.hz),[2000])
  assert.deepEqual(bank(pair).paths[3].filters,[])
  validate(pair)
  setOutputs(p,0,2,3,false)
  assert.deepEqual(activeNames(m),['Woofer','Midrange','Line'])
  assert.deepEqual(b.xo.edges.map(e=>e?.hz),[2000,undefined])
  assert.deepEqual(fixed(3),[])
  assert.deepEqual(fixed(1),[['LP4',2000]])
  assert.deepEqual(fixed(2),[['HP',2000]])
  assert.equal(b.paths[1].filters[0],manual)
  validate(p)
})

test('a shortage in the second speaker cancels the entire crossover edit',()=>{
  const p=blank()
  bank(p,1).paths[1].filters=Array.from({length:14},()=>newFilter())
  const e=new Editor(p)
  assert.throws(()=>e.edit(q=>applyCrossover(q,0,[0,1],newCrossover([2000]))),/Right speaker/)
  assert.equal(e.current,p)
  assert.equal(p.modules[0].outputs.length,2)
  assert.equal(e.undoStack.length,0)
})

test('Auto waits for horizontal motion and keeps the swipe through inertia',()=>{
  const plot=new TimePlot()
  plot.reset(10)
  Object.assign(plot,{left:50,width:800,earliest:0})
  const pointer={offsetX:250,offsetY:100}
  const atCursor=()=>plot.start+plot.duration*.25
  const initial=atCursor()
  plot.scroll(0,40,{...pointer,timeStamp:0,wheelDeltaY:-120})
  plot.scroll(0,65,{...pointer,timeStamp:5})
  assert.equal(plot.duration,10)
  for (const [timeStamp,dx,dy,momentum] of [[10,50,3],[20,10,-40],[30,0,100],
    [300,20,1,true],[360,0,-120,true],[370,0,-1,true]])
    plot.scroll(dx,dy,{...pointer,timeStamp,momentum})
  near(atCursor(),initial+1,1e-10)
  assert.equal(plot.duration,10)
  plot.scroll(0,-10,{...pointer,timeStamp:380,momentum:false,wheelDeltaY:120})
  const first=plot.duration
  assert.ok(first<10)
  plot.scroll(0,-2,{...pointer,timeStamp:400})
  assert.ok(plot.duration<first)
  const afterWheel=plot.duration
  for (const [timeStamp,dy] of [[800,-58],[810,-84],[820,-100]])
    plot.scroll(0,dy,{...pointer,timeStamp})
  assert.equal(plot.duration,afterWheel)
  plot.scroll(0,-100*Math.log(2),{...pointer,timeStamp:830,ctrlKey:true})
  near(plot.duration,afterWheel/2,1e-10)
  near(atCursor(),initial+1,1e-10)
})

test('Auto replays repeated pixel steps in order at their original zoom anchors',()=>{
  const auto=new TimePlot(),mouse=new TimePlot()
  mouse.input='mouse'
  for (const plot of [auto,mouse]) {
    plot.reset(10)
    Object.assign(plot,{left:50,width:800,earliest:0})
  }
  for (const [timeStamp,offsetX,dy] of [[0,100,-24],[10,650,24],[20,250,-24]]) {
    for (const plot of [auto,mouse]) plot.scroll(0,dy,{offsetX,offsetY:100,timeStamp})
    if (timeStamp<20) assert.equal(auto.duration,10)
  }
  assert.ok(mouse.duration<10)
  assert.equal(auto.duration,mouse.duration)
  assert.equal(auto.start,mouse.start)
})

test('Auto redraws for a lone pixel wheel step and cancels pending zoom on reset',t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  let draws=0
  const plot=new TimePlot(()=>draws++)
  plot.reset(10)
  Object.assign(plot,{left:50,width:800,earliest:0})
  const pointer={offsetX:250,offsetY:100}
  plot.scroll(0,-100,{...pointer,timeStamp:0})
  assert.equal(plot.duration,10)
  t.mock.timers.tick(50)
  near(plot.duration,10*2**(-100/360),1e-10)
  assert.equal(draws,1)
  plot.scroll(0,-100,{...pointer,timeStamp:500})
  plot.reset(5)
  t.mock.timers.tick(100)
  assert.equal(plot.duration,5)
  assert.equal(draws,1)
})

test('Auto zooms immediately with line-mode and discrete wheels, while Trackpad suppresses both',()=>{
  const plot=new TimePlot()
  Object.assign(plot,{left:50,width:800,earliest:0})
  const pointer={offsetX:250,offsetY:100}
  plot.reset(10)
  plot.scroll(0,-48,{...pointer,timeStamp:0,deltaMode:1})
  const first=plot.duration
  assert.ok(first<10)
  plot.scroll(0,-100,{...pointer,timeStamp:500,deltaMode:0,wheelDeltaY:120})
  assert.ok(plot.duration<first)
  plot.input='trackpad'
  plot.reset(10)
  plot.scroll(0,-48,{...pointer,deltaMode:1})
  plot.scroll(0,-100,{...pointer,deltaMode:0,wheelDeltaY:120})
  assert.equal(plot.duration,10)
  plot.scroll(0,-100*Math.log(2),{...pointer,ctrlKey:true})
  near(plot.duration,5,1e-10)
})

test('Mouse zooms time with a smooth wheel and Shift targets only the hovered amplitude axis',()=>{
  const plot=new TimePlot()
  plot.input='mouse'
  plot.reset(10)
  Object.assign(plot,{left:50,width:800,height:500,earliest:0,panes:['impulse','step']})
  const pointer={offsetX:250,offsetY:300}
  const initial=plot.start+plot.duration*.25
  for (let i=0;i<80;i++) plot.scroll(0,-.5,pointer)
  near(plot.start+plot.duration*.25,initial,1e-10)
  assert.ok(plot.duration>5 && plot.duration<10)
  plot.scroll(0,40,pointer)
  near(plot.duration,10,1e-10)
  plot.zoom={impulse:{factor:1},step:{factor:1,offset:0,top:250,h:200}}
  plot.scroll(-90,0,{...pointer,shiftKey:true})
  assert.ok(plot.zoom.step.factor>1)
  assert.equal(plot.zoom.impulse.factor,1)
  near(plot.duration,10,1e-10)
})

test('selector, gain and Q gestures use the section alone',()=>{
  const f=newFilter('LS',90,3,1)
  assert.deepEqual(position(f),[90,3])
  assert.deepEqual(position(newFilter('HP',100,9)),[100,0])
  const drag={f,x0:100,y0:100}
  assert.deepEqual(adjustment(drag,100,80,900,360,54),{frequency:90,gain:6})
  assert.deepEqual(adjustment({...drag,wing:1},200,100,900,360,54),{q:.5})
  assert.deepEqual(adjustment({...drag,f:{...f,xo:'split0'}},200,80,900,360,54),{})
})

test('dragging a filter preserves fractional parameters and the untouched axis',()=>{
  const f=newFilter('PK',20.125,1.23456,Math.SQRT1_2)
  const drag={f,x0:100,y0:100}
  assert.deepEqual(adjustment(drag,100,99,900,360,54),{frequency:f.frequency,gain:f.gain+.15})
  const moved=adjustment(drag,101,100,900,360,54)
  assert.equal(moved.gain,f.gain)
  assert.ok(moved.frequency>f.frequency && moved.frequency<f.frequency+1)
  const wing=adjustment({...drag,wing:1},101,100,900,360,54)
  assert.ok(wing.q<f.q && wing.q>0)
})

test('manual channel and Common EQ edits preserve gain and Q outside the editor record range',()=>{
  const p=blank()
  for (const ci of [0,1]) {
    const c=ctx(p,ci)
    const f=editSlot(c,1,'gain',-36)
    editSlot(c,1,'q',60)
    editSlot(c,1,'type','LS')
    const drag={f,x0:100,y0:100}
    assert.equal(adjustment(drag,100,110,900,360,54).gain,-37.5)
    assert.equal(adjustment({...drag,wing:1},0,100,900,360,54).q,120)
  }
  const paths=bank(readProject(JSON.stringify(p))).paths
  for (const {filters:[f]} of paths.slice(0,2)) assert.deepEqual([f.gain,f.q],[-36,60])
})

test('limiter edits and project reload preserve full precision independent of the device words',()=>{
  const p=blank(),s=p.modules[0].system,l=s.limiters[0]
  assert.equal(l.attack,.97)
  assert.equal(l.release,.99995)
  editLimiter(s,1,'attackMs',20.3)
  editLimiter(s,1,'releaseMs',99.9)
  assert.equal(l.attack,1-.025/20.3)
  assert.equal(l.release,1-.0048/(99.9-5))
  near(limiterMath.values(s,1).release,99.9,1e-9)
  for (const [key,value] of Object.entries({threshold:1.1234567890123,attack:.912345678901,release:.999941234567})) {
    editLimiter(s,1,key,value)
    assert.equal(l[key],value)
  }
  const next=readProject(JSON.stringify(p))
  limiter({mod:p.modules[0],mi:0}).apply(next,new Set(['softclip']))
  assert.deepEqual(next,p)
})

test('FusionAmp limiter readback preserves the individual Q8.24 steps',()=>{
  const l=limiterMath
  const release=coefficientValue(0x00fffcaf)
  assert.equal(coefficientWord(l.coefficient('release',99.9)),0x00fffcaf)
  near(l.ms('release',release),99.85351802120141,1e-11)
  assert.equal(coefficientWord(l.coefficient('attack',20.3)),0x00ffaf4a)
  const min=coefficientValue(0x00e66666),max=coefficientValue(0x00fffcb9),step=2**-24
  assert.equal(l.coefficient('release',101),.99995)
  assert.equal(l.coefficient('release',5),.9)
  assert.equal(l.coefficient('attack',500),.99995)
  for (const key of ['attack','release']) {
    assert.equal(l.ms(key,min-step),null)
    assert.equal(l.ms(key,max+step),null)
    for (const c of [min,min+step,release-step,release,max]) {
      const ms=l.ms(key,c)
      assert.ok(Number.isFinite(ms))
      assert.equal(coefficientWord(l.coefficient(key,ms)),c*2**24)
    }
  }
})

test('threshold conversions use the amplifier code, physical output and BTL load',()=>{
  const l=limiterMath,s=createProject({outputs:3}).modules[0].system
  assert.equal(l.values(s,1).power,null)
  assert.throws(()=>editLimiter(s,1,'power',100),/amplifier/)
  const expected=[0x064041f7,0x03c834e9,0x04b69370,0x03452bcd,0x02df4991,0x02b5935d,0x01e540b9,0x02df4991]
  for (const [i,word] of expected.entries()) {
    s.amp=i+1
    editLimiter(s,1,'power',100)
    assert.equal(coefficientWord(s.limiters[0].threshold),word)
    assert.equal(s.limiters[0].threshold,20*l.scale(s.amp,false,1))
    near(l.values(s,1).volts,20,1e-12)
    near(l.values(s,1).power,100)
    editLimiter(s,3,'volts',20)
    assert.equal(coefficientWord(s.limiters[2].threshold),0x056714e5)
  }
  s.amp=6
  editLimiter(s,2,'volts',20)
  assert.equal(coefficientWord(s.limiters[1].threshold),0x0567dd86)
  s.amp=5
  s.bridged=true
  s.limiters[1].ohms=8
  editLimiter(s,2,'power',100)
  assert.equal(coefficientWord(s.limiters[1].threshold),0x016fa4c9)
  near(l.values(s,2).volts,20)
  assert.equal(s.limiters[1].ohms,8)
  assert.throws(()=>editLimiter(s,3,'volts',80),/threshold/)
  assert.equal(coefficientWord(s.limiters[2].threshold),0x056714e5)
})

test('the power rating matches only the same Q8.24 threshold word',()=>{
  const s=blank().modules[0].system
  s.amp=5
  s.limiters[0].watts=100
  editLimiter(s,1,'power',100)
  assert.equal(limiterMath.values(s,1).mismatch,false)
  editLimiter(s,1,'threshold',s.limiters[0].threshold+2**-24)
  assert.equal(limiterMath.values(s,1).mismatch,true)
})

test('extended xx1 exposes the CH3 limiter and validates the load',()=>{
  const p=blank(),m=p.modules[0]
  m.system.native=1
  const form=limiter({mod:m,mi:0})
  assert.match(form.body,/CH3 Threshold · W/)
  assert.doesNotMatch(form.body,/CH2 Threshold/)
  for (const ohms of [0,2.55,26]) {
    m.system.limiters[0].ohms=ohms
    assert.throws(()=>validate(p),/Limiter/)
  }
})

test('mode gating, signed mixer, limiter constraints and output parking',()=>{
  const p=blank(),m=p.modules[0],b=bank(p)
  b.source='User mixer'
  assert.throws(()=>validate(p),/mixer/)
  Object.assign(m.system,{oem:true,stereo:true,serial:'local ref'})
  b.mix[0]=[.1,-.1]
  assert.equal(mixWord(.1),25/256)
  assert.equal(mixWord(-.1),-26/256)
  assert.equal(mixWord(.5-2**-30),127/256)
  assert.equal(mixWord(-.5-2**-30),-129/256)
  assert.equal(routeGain(m,b,1,'right'),-26/256)
  assert.equal(routeGain(m,b,1,'right',false),-.1)
  assert.deepEqual(b.mix[0],[.1,-.1])
  assert.equal(routeGain(m,b,2,'eq'),1)
  setOutputs(p,0,2,3)
  b.paths[3].delay=11
  setOutputs(p,0,2,2)
  assert.equal(activeCount(m),2)
  setOutputs(p,0,2,3)
  assert.equal(b.paths[3].delay,11)
  validate(p)
  m.system.limiters[1].release=1
  assert.throws(()=>validate(p),/Limiter/)
  m.system.limiters[1].release=.98
  b.paths[1].delay=33
  assert.throws(()=>validate(p),/32 ms/)
})

test('named browser copies guard overwrites and handle storage failures',()=>{
  const data=new Map([['other','untouched']])
  const storage={
    get length(){ return data.size },key:i=>[...data.keys()][i],
    setItem:(k,v)=>data.set(k,v),getItem:k=>data.get(k)??null,
  }
  const p=createProject()
  storeProject(storage,'A',p)
  assert.deepEqual(browserProjects(storage),['A'])
  assert.throws(()=>storeProject(storage,'A',blank()),/in use/)
  assert.deepEqual(readProject([...data.values()].at(-1)),p)
  storeProject(storage,'A',blank(),true)
  storage.setItem=()=>{throw new Error()}
  assert.throws(()=>storeProject(storage,'B',p),/full/)
  assert.equal(data.get('other'),'untouched')
})

test('reload chooses a saved copy by name, never overwrites a file or revives an unrelated draft',()=>{
  const store=()=>{
    const data=new Map()
    return {get length(){return data.size},key:i=>[...data.keys()][i],getItem:k=>data.get(k)??null,
      setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)}
  }
  const tab=store(),local=store(),p=createProject({outputs:3}),view={module:p.modules[1].id}
  storeProject(local,'Three way',p)
  assert.deepEqual(restoredTab(tab,local).project,p)
  storeProject(local,'Two way',blank())
  assert.deepEqual(restoredTab(tab,local),{choose:true})
  rememberTab(tab,{name:'Three way'},p,view)
  assert.deepEqual(restoredTab(tab,local),{project:p,target:{name:'Three way'},view})
  rememberTab(tab,{file:{name:'project.dspop'}},p,view)
  assert.deepEqual(restoredTab(tab,local),{project:p,target:{source:'project.dspop'},view})
  const limited={...tab,setItem:(key,value)=>{
    if (value.length>100) throw new Error('Quota exceeded')
    tab.setItem(key,value)
  }}
  rememberTab(limited,{source:'large.dspop'},p,view)
  assert.throws(()=>restoredTab(tab,local),/Reopen large.dspop/)
  rememberTab(tab,null,p,view)
  assert.equal(restoredTab(tab,local),null)
  rememberTab(tab,{name:'Deleted'},p,view)
  assert.throws(()=>restoredTab(tab,local),/missing/)
  rememberTab(tab,{name:'Three way'},p,view)
  local.setItem('dsp-op:project:Three way','bad json')
  assert.throws(()=>restoredTab(tab,local))
  assert.equal(local.getItem('dsp-op:project:Three way'),'bad json')
})

test('file writer saves the whole project, aborts on failure and reports a failed close',async()=>{
  let content,closed=false,aborted=false
  const writer={write:v=>content=v,close:()=>closed=true,abort:()=>aborted=true}
  const handle={createWritable:async()=>writer}
  const p=createProject()
  await writeProject(handle,p)
  assert.deepEqual(readProject(content),p)
  assert.equal(closed,true)
  writer.close=()=>{ throw new Error('disk full') }
  await assert.rejects(writeProject(handle,p),/disk full/)
  writer.write=()=>{ throw new Error('denied') }
  await assert.rejects(writeProject(handle,p),/denied/)
  assert.equal(aborted,true)
})


test('octave smoothing treats the same dB ripple equally across octaves',()=>{
  const ripple=hz=>[10**((3+6*Math.cos(12*Math.PI*Math.log2(hz/80)))/20),0]
  const narrow=smoothMagnitude(ripple,12),wide=smoothMagnitude(ripple,6)
  for (const hz of [80,1280,10240]) {
    near(narrow(hz),6)
    near(wide(hz),3)
    near(magnitude(ripple(hz)),9)
  }
})

test('smoothing renormalises at measured boundaries and stops at gaps',()=>{
  const level=smoothMagnitude(hz=>hz<500 || hz>900?null:hz<630?[.5,0]:hz>650?[2,0]:null,3)
  near(level(500),-6.0206)
  near(level(620),-6.0206)
  near(level(660),6.0206)
  near(level(900),6.0206)
  assert.equal(level(640),null)
})

test('the phase grid resolves a 48 ms delay even on a narrow phone screen',()=>{
  const grid=plotGrid(270,48)
  assert.equal(grid[0],20)
  assert.equal(grid.at(-1),20000)
  for (let i=1;i<grid.length;i++) {
    const delta=grid[i]-grid[i-1]
    assert.ok(delta>0 && 360*delta*.048<=60.0001)
  }
  assert.equal(plotGrid(270,0).length,271)
})
