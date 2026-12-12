import test from 'node:test'
import assert from 'node:assert/strict'
import profile from '../src/profiles/fusion.mjs'
import { magnitude, phase, stepResponse, sum } from '../src/dsp.mjs'
import { transfer, coefficientBytes } from '../src/drivers/fusion.mjs'
import { createProject, newFilter, newBiquad, validate, Editor } from '../src/project.mjs'
import { previewImport } from '../src/files.mjs'
import { readFilters, writeFilters, readTextData, writeMeasurement, readWav, writeWav,
  measurement, estimateImpulse, hasPhase, parseBiquads, readBiquads, writeBiquads, formatBiquad } from '../src/exchange.mjs'

const close=(v,w,err=.0001)=>assert.ok(Math.abs(v-w)<err,`${v} expected ${w}`)
const response={name:'Nearfield',kind:'response',m:0,c:1,offset:-80,timed:true,position:'Desk',
  points:[[20,80,170],[180,80,-170]]}
const ir={kind:'impulse',rate:48000,samples:[0,1,0,0],origin:0,offset:0}

test('REW filter text preserves gain, Q, bypass and the equivalent LR4 transfer',()=>{
  const filters=readFilters('Filter Settings file\nFilter 1: ON PK Fc 53.1 Hz Gain -4.25 dB Q 3.42\nFilter 2: OFF HP Fc 43 Hz\nFilter 3: ON None',profile.rate)
  assert.equal(filters.length,2)
  assert.equal(filters[1].enabled,false)
  assert.equal(filters[0].gain,-4.25)
  filters.push(newFilter('LP4',1720),newFilter('HS',7200,1.35,.72))
  const copy=readFilters(writeFilters(filters),profile.rate)
  assert.equal(copy.length,5)
  assert.equal(copy[1].enabled,false)
  for(const hz of [30,600,1720,10000])
    assert.deepEqual(transfer([{filters}])(hz),transfer([{filters:copy}])(hz))
  assert.throws(()=>readFilters('Filter 1: ON PA Fc 10 Hz'),/Line 1/)
})

test('Standard, inverted feedback and SOS agree, including non-unit a0 and named blocks',()=>{
  const expected=[[.25,.125,-.5,-.5,.25],[1,0,0,0,0]]
  assert.equal(formatBiquad(expected[0]),'0.25 0.125 -0.5 -0.5 0.25')
  assert.equal(formatBiquad(expected[0],'feedback'),'0.25 0.125 -0.5 0.5 -0.25')
  assert.equal(formatBiquad(expected[0],'sos'),'0.25 0.125 -0.5 1 -0.5 0.25')
  assert.deepEqual(readBiquads('# two rows\n5e-1, 0.25, -1, 2, -1, .5\n1 0 0 0 0'),expected)
  assert.deepEqual(readBiquads('b0=.5 b1=.25 b2=-1 a0=2 a1=-1 a2=.5','feedback'),[expected[0]])
  assert.deepEqual(readBiquads('biquad1,\nb0=.25,\nb1=.125,b2=-.5,\na1=.5,a2=-.25,\nbiquad2,\nb0=1,b1=0,b2=0,a1=0,a2=0','feedback'),expected)
  for (const format of ['standard','feedback','sos']) {
    const text=expected.map(row=>formatBiquad(row,format)).join('\n')
    assert.deepEqual(readBiquads(text,format),expected)
    assert.deepEqual(readBiquads(formatBiquad(expected[0],format,true),format),[expected[0]])
  }
  // Both signs are stable here, so choosing the convention matters.
  assert.deepEqual(readBiquads('1 0 0 .25 .125'),[[1,0,0,.25,.125]])
  assert.deepEqual(readBiquads('1 0 0 .25 .125','feedback'),[[1,0,0,-.25,-.125]])
})

test('a six-value row always uses SOS and leaves the five-value convention intact',()=>{
  const mixed='1 0 0 .25 -.125\n2 0 0 2 -.5 .25\n1 0 0 .25 -.125'
  const row=[1,0,0,-.25,.125]
  assert.deepEqual(parseBiquads(mixed,'feedback'),{rows:[row,row,row],sosCount:1})
  const standard=[1,0,0,.25,-.125]
  assert.deepEqual(parseBiquads(mixed),{rows:[standard,row,standard],sosCount:1})
  assert.deepEqual(readBiquads('b0=1 b1=0 b2=0 a1=.25 a2=-.125\nb0=2 b1=0 b2=0 a0=2 a1=-.5 a2=.25','feedback'),[row,row])
})

test('coefficient parsing rejects malformed and unstable sections',()=>{
  for (const text of ['','1 0 0','1,,0,0,0','b0=1 b1=2 b2=3 a2=0 a1=0'])
    assert.throws(()=>readBiquads(text,'sos'))
  assert.throws(()=>readBiquads('1 0 0 0 0 0','feedback'),/a0/)
  assert.throws(()=>readBiquads('1 0 0 0 0','unknown'),/format/)
  assert.throws(()=>readBiquads('1 0 0 0 0\n1 0 0 1.1 0','sos'),/Biquad 2.*Unstable/)
  assert.throws(()=>readFilters('Filter 1: ON BQ Fc 200 Hz Q 1'),/Unsupported/)
})

test('device limits apply to the bank after gain and polarity, without changing the source',()=>{
  const p=createProject(),path=p.presets[0].banks[0].paths[1]
  path.filters=readBiquads('1 0 0 .999999999 0').map(newBiquad)
  assert.throws(()=>validate(p),/after Q8.24/)
  path.filters=readBiquads('128 0 0 0 0').map(newBiquad)
  assert.throws(()=>validate(p),/range/)
  path.trim=-6
  validate(p)
  assert.equal(path.filters[0].coefficients[0],128)
})

test('SOS export preserves the cascade before trim, including holes, bypass and LR4',()=>{
  const filters=[newBiquad([.254000006,.3,-.4,-.6,.5]),{...newFilter('PK',100,3),slot:3,enabled:false},
    {...newFilter('LP4',2100),slot:4}, {...newFilter('HS',10000,-1),slot:6}]
  assert.throws(()=>writeFilters(filters),/SOS/)
  const rows=readBiquads(writeBiquads(filters,profile),'sos')
  assert.equal(rows.length,6)
  assert.deepEqual(rows[0],filters[0].coefficients)
  assert.deepEqual(rows.slice(1,3),[[1,0,0,0,0],[1,0,0,0,0]])
  const out=fs=>coefficientBytes({filters:fs,trim:-6,inverted:true},15)
  assert.deepEqual(out(rows.map(newBiquad)),out(filters))
})

test('REW data handles absent phase and interpolation across the wrap',()=>{
  const {points}=response
  assert.deepEqual(readTextData(writeMeasurement(points)),points)
  assert.equal(hasPhase({kind:'response',points:readTextData('50 90\n100 90')}),false)
  assert.equal(hasPhase({kind:'response',points:readTextData('50,90,0\n100,90,0')}),false)
  close(Math.abs(phase(measurement(response)(100))),180)
  assert.equal(measurement(response)(10),null)
  assert.throws(()=>readTextData('50 0\nbad'),/line 2/)
  assert.throws(()=>readTextData('0.2\nInfinity',true))
})

test('captured processing is divided out before predicting new EQ',()=>{
  const filters=[newFilter('PK',100,3)]
  const a={...response,baseline:[{filters:[]},{filters}]}
  close(magnitude(measurement(a,a.baseline,profile)(100)),0)
  close(magnitude(measurement(a,[{filters:[]}],profile)(100)),-3,.05)
  const driver=measurement(response,[{filters:[]}],profile)
  close(magnitude(sum([driver,driver])(100)),6.0206)
})

test('WAV preserves sample rate, asymmetric samples and values outside unity',()=>{
  const data=[-1.25,0,.5,-.625,.25]
  const bytes=writeWav(data,93750)
  const parsed=readWav(bytes)
  assert.equal(parsed.rate,93750)
  assert.deepEqual(parsed.read(0),data)
  assert.throws(()=>parsed.read(1),/channel/)
  assert.throws(()=>readWav(bytes.slice(0,-2)),/Truncated/)
  assert.deepEqual(readTextData(data.join('\n'),true),data)
})

test('select a PCM stereo channel without mixing',()=>{
  const bytes=writeWav([0,0],44100)
  const v=new DataView(bytes)
  v.setUint16(20,1,true)
  v.setUint16(22,2,true)
  v.setUint16(34,16,true)
  v.setInt16(44,-32768,true)
  v.setInt16(50,8192,true)
  assert.deepEqual(readWav(bytes).read(0),[-1,0])
  assert.deepEqual(readWav(bytes).read(1),[0,.25])
})

test('time zero and level offset survive prediction with a delayed, inverted path',()=>{
  const a={...ir,rate:profile.rate,origin:1,samples:[-.25,1,.5],offset:20*Math.log10(2)}
  const raw=measurement(a).impulse(.005)
  const prediction=measurement(a,[{filters:[],delay:1,inverted:true}],profile).impulse(.005)
  assert.equal(raw.origin,1)
  assert.equal(prediction.origin,1-94)
  assert.deepEqual([...raw.samples.slice(0,3)],[-.5,2,1])
  assert.deepEqual([...stepResponse(prediction.samples).slice(0,3)],[.5,-1.5,-2.5])
  assert.deepEqual(a.samples,[-.25,1,.5])
})

test('a late echo cannot wrap into the predicted attack at a different sample rate',()=>{
  const a={...ir,samples:Array(33000).fill(0)}
  a.samples[1]=1
  a.samples[32768]=-.5
  const prediction=measurement(a,[{filters:[]}],profile)
  const {samples,origin}=estimateImpulse(prediction,a.rate,.005,[a])
  close(samples[origin],0,1e-10)
  close(samples[origin+1],1,1e-10)
  close(stepResponse(samples)[origin+2],1,1e-10)
  close(samples[origin+32768],-.5,1e-10)
})

test('impulse spectra respect time zero, sample rate and coefficient order',()=>{
  close(phase(measurement(ir)(12000)),-90)
  close(phase(measurement({...ir,origin:1})(12000)),0)
  close(magnitude(measurement({...ir,samples:[.5,.25]})(0)),20*Math.log10(.75))
  assert.equal(measurement(ir)(25000),null)
})

test('saved projects are self-contained and reject corrupted measurements',()=>{
  const p=createProject()
  p.assets=[response,{...ir,name:'Impulse',m:1,c:1,position:'Desk',timed:false},
    {...ir,kind:'fir',name:'FIR',m:1,c:1,position:'Filter',timed:false}]
  assert.deepEqual(validate(JSON.parse(JSON.stringify(p))),p)
  const broken=structuredClone(p)
  broken.assets[0].points.reverse()
  assert.throws(()=>validate(broken),/increasing/)
  broken.assets=p.assets.slice(1).map(a=>({...a,rate:0}))
  assert.throws(()=>validate(broken),/sample rate/)
})

function formData(kind,content,options={}) {
  const data=new FormData()
  data.set('kind',kind)
  data.set('file',new File([content], 'test.'+kind))
  for (const [k,v] of Object.entries(options)) data.set(k,v)
  return data
}

test('file preview recognises SOS in miniDSP mode and defaults to Standard for five values',async()=>{
  const p=createProject(), target={pi:0,mi:0,ci:0}
  const row=[1,0,0,-.25,.125]
  const a=await previewImport(p,target,formData('biquads','1 0 0 -.25 .125'))
  const b=await previewImport(p,target,formData('biquads','2 0 0 2 -.5 .25',{format:'feedback'}))
  assert.match(b.message,/SOS \(MATLAB \/ SciPy\).*1 of 1/)
  for (const {next} of [a,b]) assert.deepEqual(next.presets[0].banks[0].paths[0].filters[0].coefficients,row)
})

test('coefficient file preview respects common capacity, trim and fixed crossovers',async()=>{
  const p=createProject({example:true}), target={pi:0,mi:0,ci:1}
  const paths=p.presets[0].banks[0].paths
  paths[1].trim=12
  const before=structuredClone(p)
  const data=(text,mode='replace')=>formData('biquads',text,{format:'standard',mode})
  const two='.35 .2 0 1 -.25 .125\n1 0 0 0 0'
  const result=await previewImport(p,target,data(two))
  const next=result.next.presets[0].banks[0].paths[1]
  assert.deepEqual(next.filters.map(f=>f.type),['BQ','BQ','LP4'])
  assert.equal(next.filters[2].slot,14)
  assert.equal(next.filters[0].coefficients[0],.35)
  const fullText=writeBiquads(next.filters,profile)
  const changed=fullText.trim().split('\n')
  for (const i of [13,14]) changed[i]=changed[i].split(' ').map(v=>Number(v).toFixed(8)).join(' ')
  const reimport=await previewImport(result.next,target,data(changed.join('\n')))
  const restored=reimport.next.presets[0].banks[0].paths[1]
  assert.deepEqual(restored.filters.at(-1),next.filters.at(-1))
  assert.deepEqual(coefficientBytes(restored,15),coefficientBytes(next,15))
  const tail=changed[14].split(' ').map(Number)
  tail[0]+=2**-24
  changed[14]=tail.join(' ')
  await assert.rejects(previewImport(result.next,target,data(changed.join('\n'))),/Section 15.*fixed/)
  const append=await previewImport(result.next,target,data(two,'append'))
  assert.match(append.message,/sections · 3, 4/)
  const common={...target,ci:0}
  const row='1 0 0 0 0\n'
  const full=await previewImport(p,common,data(row.repeat(9)))
  assert.equal(full.next.presets[0].banks[0].paths[0].filters.length,9)
  await assert.rejects(previewImport(p,common,data(row.repeat(10))),/No room/)
  await assert.rejects(previewImport(p,target,data(row.repeat(14))),/No room/)
  await assert.rejects(previewImport(p,target,data('100 0 0 0 0')),/range/)
  assert.deepEqual(p,before)
})

test('preview and commit files through the import form, reopen and undo',async()=>{
  const e=new Editor(createProject({example:true}))
  const original=e.current
  const destination={pi:0,mi:0,ci:1}
  const batch=[
    formData('filters','Filter 1: ON PK Fc 80 Hz Gain 2 dB Q 1',{mode:'replace'}),
    formData('response','20 80 10\n20000 82 0',{position:'Seat',offset:-80,baseline:'on',timed:'on'}),
    formData('impulse',writeWav([0,1,-.125],48000),{channel:1,position:'Seat',origin:1}),
    formData('fir','0.1\n0.8\n0.1',{rate:62500}),
  ]
  for (const data of batch) {
    const before=JSON.stringify(e.current)
    const result=await previewImport(e.current,destination,data)
    assert.equal(JSON.stringify(e.current),before)
    assert.ok(result.message)
    e.commitPreview(result.next)
  }
  const p=validate(JSON.parse(JSON.stringify(e.current)))
  assert.deepEqual(p.presets[0].links,original.presets[0].links)
  assert.deepEqual(p.assets[0].baseline[1].filters.at(-1),original.presets[0].banks[0].paths[1].filters.at(-1))
  assert.equal(p.assets[0].baseline[1].filters[0].frequency,80)
  assert.equal(p.assets[1].origin,1)
  const {rate,samples}=p.assets[2]
  assert.equal(rate,62500)
  assert.deepEqual(readWav(writeWav(samples,rate)).read(0),samples.map(Math.fround))
  assert.deepEqual(samples,[.1,.8,.1])
  for (const _ of batch) e.undo()
  assert.equal(e.current,original)
})

test('failed previews preserve the destination, filters and links',async()=>{
  const p=createProject()
  const before=JSON.stringify(p)
  const target={pi:0,mi:1,ci:1}
  const invalid=[
    formData('filters','Filter 1: ON LPQ Fc 5000 Hz Q 1\n'.repeat(16),{mode:'replace'}),
    formData('response','20 80 10\n10 83 21',{position:'Seat'}),
    formData('fir','1\n0'),
    formData('impulse',writeWav([0,1],48000),{channel:3,position:'Seat'}),
  ]
  for (const data of invalid) await assert.rejects(previewImport(p,target,data))
  assert.equal(JSON.stringify(p),before)
})
