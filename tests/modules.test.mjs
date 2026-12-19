import test from 'node:test'
import assert from 'node:assert/strict'
import profile from '../src/profiles/fusion.mjs'
import { Editor, createProject, readProject, validate, link, group, newFilter, applyCrossover } from '../src/project.mjs'
import { addModule, removeModule, matches, copySettings, sameBank } from '../src/modules.mjs'
import { newCrossover } from '../src/crossover.mjs'
import { projectMatches, storeProject } from '../src/storage.mjs'

test('opening a project requires unique module IDs and preserves them',()=>{
  const p=createProject({count:3})
  const open=()=>readProject(JSON.stringify(p))
  assert.deepEqual(open().modules,p.modules)
  p.modules[2].id=p.modules[1].id
  assert.throws(open,/unique ID/)
  delete p.modules[2].id
  assert.throws(open,/unique ID/)
})

test('duplicating an assigned speaker keeps internal links, with no inherited serial or cross-speaker links',()=>{
  const p=createProject({example:true}),pr=p.presets[0]
  p.modules[0].system.serial='LEFT'
  const [a,b]=pr.banks
  link(pr,'delay',[a.paths[1].id,a.paths[2].id,b.paths[1].id])
  const index=addModule(p,'Bench',{source:0})
  assert.equal(index,2)
  validate(p)
  assert.deepEqual(matches(p,'LEFT',profile.id),[0])
  assert.equal(p.modules[index].system.serial,'')
  const copy=pr.banks[index]
  assert.deepEqual(group(pr,copy.paths[1].id,'delay'),copy.paths.slice(1).map(x=>x.id))
  assert.equal(group(pr,a.paths[1].id,'delay').length,3)
  assert.notEqual(copy.paths[1].filters[0].id,a.paths[1].filters[0].id)
  assert.ok(sameBank(profile,copy.paths[1],a.paths[1]))
  assert.deepEqual(copy.xo,a.xo)
  copy.paths[1].filters[0].frequency++
  assert.ok(!sameBank(profile,copy.paths[1],a.paths[1]))
})

test('remove and undo reindex measurements and banks, preserving other identities and settings',()=>{
  const p=createProject({example:true,count:3})
  p.assets=[0,1,2].map(m=>({name:'IR '+m,kind:'impulse',m,c:1,rate:48000,samples:[1,0],
    origin:0,timed:true,position:'Desk',offset:0}))
  const e=new Editor(p),last=p.modules[2]
  e.edit(next=>removeModule(next,1))
  assert.deepEqual(e.current.modules[1],last)
  assert.deepEqual(e.current.assets.map(a=>[a.name,a.m]),[['IR 0',0],['IR 2',1]])
  assert.equal(e.current.assets[1].samples,p.assets[2].samples)
  assert.equal(p.assets[2].m,2)
  assert.equal(e.current.presets[0].links[0].ids.length,4)
  for (const [i,pr] of e.current.presets.entries()) assert.deepEqual(pr.banks[1],p.presets[i].banks[2])
  e.undo()
  assert.equal(e.current,p)
  e.redo()
  e.edit(q=>removeModule(q,0))
  assert.throws(()=>e.edit(q=>removeModule(q,0)),/at least one/)
})

test('mapped copy preserves serial, untargeted presets, fixed splits and unrelated links',()=>{
  const p=createProject({example:true,count:3})
  const [a,b,c]=p.presets[0].banks
  p.modules[2].system.serial='BENCH'
  link(p.presets[0],'trim',[b.paths[2].id,c.paths[2].id])
  link(p.presets[0],'delay',[b.paths[2].id,c.paths[2].id])
  a.paths[1].trim=-3
  a.paths[1].delay=.0001
  const {next,changes}=copySettings(p,0,2,{mapping:[0,1],presets:[0],levels:true,filters:true})
  const result=next.presets[0],dest=result.banks[2]
  assert.equal(dest.paths[2].trim,-3)
  assert.equal(dest.paths[2].delay,.0001)
  assert.equal(group(result,c.paths[2].id,'delay').length,1)
  assert.equal(group(result,c.paths[2].id,'trim').length,1)
  assert.deepEqual(dest.paths[2].filters.find(f=>f.xo),c.paths[2].filters.find(f=>f.xo))
  assert.deepEqual(dest.paths[1],c.paths[1])
  assert.deepEqual(next.presets.slice(1),p.presets.slice(1))
  assert.deepEqual(next.modules,p.modules)
  assert.equal(b.paths[2].trim,0)
  assert.equal(changes.length,3)
  validate(next)
})

test('copy checks crossover tail collisions atomically and distinguishes DSP equality from editor data',()=>{
  const p=createProject(),[a,b]=p.presets[0].banks
  applyCrossover(p,0,[0],newCrossover([2100]))
  b.paths[2].filters=[{...newFilter(),slot:15}]
  const before=JSON.stringify(p)
  const opts={presets:[0],mapping:[1,2],crossover:true}
  assert.throws(()=>copySettings(p,0,1,opts),/occupied/)
  assert.throws(()=>copySettings(p,0,1,{...opts,mapping:[2,1]}),/same output/)
  assert.equal(JSON.stringify(p),before)
  a.paths[0].filters=[{...newFilter(),enabled:false}]
  assert.ok(sameBank(profile,a.paths[0],b.paths[0],true))
  const {next,changes}=copySettings(p,0,1,{...opts,filters:true,common:true})
  assert.ok(changes.some(s=>s.includes('same DSP words')))
  const target=next.presets[0].banks[1]
  assert.equal(target.paths[0].filters[0].enabled,false)
  assert.deepEqual(target.xo,a.xo)
  assert.ok(sameBank(profile,a.paths[2],target.paths[2]))
})

test('copy compares the actual first section after gain and preserves the raw numerator',()=>{
  const p=createProject(),[a,b]=p.presets[0].banks
  for (const bank of [a,b]) bank.paths[1].trim=-6
  a.paths[1].filters=[{...newFilter('BQ'),coefficients:[128,0,0,0,0]}]
  const {next}=copySettings(validate(p),0,1,{presets:[0],mapping:[1,0],filters:true})
  const path=next.presets[0].banks[1].paths[1]
  assert.equal(path.filters[0].coefficients[0],128)
  assert.ok(sameBank(profile,path,a.paths[1]))
})

test('copying one changed section keeps the identity and links of unchanged neighbouring sections',()=>{
  const p=createProject({count:3}),pr=p.presets[0]
  for (const bank of pr.banks) bank.paths[1].filters=[newFilter('PK',100,1),newFilter('HP',300)]
  pr.banks[0].paths[1].filters[0].gain=-2
  const ids=n=>pr.banks.slice(1).map(bank=>bank.paths[1].filters[n].id)
  link(pr,'frequency',ids(0))
  link(pr,'frequency',ids(1))
  const {next}=copySettings(p,0,1,{presets:[0],mapping:[1,0],filters:true})
  const [changed,kept]=next.presets[0].banks[1].paths[1].filters
  assert.notEqual(changed.id,ids(0)[0])
  assert.equal(kept.id,ids(1)[0])
  assert.deepEqual(group(next.presets[0],kept.id,'frequency'),ids(1))
  assert.equal(next.presets[0].links.length,1)
  validate(next)
})

test('copy scopes preset options, thresholds and DAC independently and retains the receiving link role',()=>{
  const p=createProject(),[a,b]=p.modules
  Object.assign(a.system,{dacNoise:7,dacFilter:3,detectOn:3,detectOff:1})
  b.system.linkRole=1
  for (const pr of p.presets) Object.assign(pr.banks[0],{volumeOffset:-2.75,lockVolume:true,adcDigitalOut:true})
  const options={presets:[1],mapping:[1,2],power:true,routing:true}
  const {next}=copySettings(p,0,1,options)
  const s=next.modules[1].system
  assert.deepEqual([s.detectOn,s.detectOff,s.dacNoise,s.linkRole],[3,1,0,1])
  assert.deepEqual(next.presets.map(pr=>pr.banks[1].volumeOffset),[0,-2.75,0])
  assert.ok(next.presets[1].banks[1].adcDigitalOut && next.presets[1].banks[1].lockVolume)
  const dac=copySettings(p,0,1,{presets:[],mapping:[1,2],dac:true}).next.modules[1].system
  assert.deepEqual([dac.dacNoise,dac.dacFilter,dac.detectOn,dac.linkRole],[7,3,0,1])
})

test('limiter copy maps the second visible output to CH3 on an extended xx1',()=>{
  const p=createProject(),[a,b]=p.modules
  b.system.native=1
  b.system.amp=4
  a.system.amp=5
  Object.assign(a.system.limiters[1],{threshold:2.67,watts:100})
  const {next}=copySettings(p,0,1,{presets:[],mapping:[0,2],limiters:true})
  const s=next.modules[1].system
  assert.equal(s.amp,4)
  assert.deepEqual(s.limiters[2],a.system.limiters[1])
  assert.deepEqual(s.limiters[1],b.system.limiters[1])
})

test('serial lookup skips unrelated storage, invalid JSON and the current browser copy',()=>{
  const data=new Map([['dsp-op:project:broken','{'],['dsp-op:sync:old','[]']])
  const storage={get length(){return data.size},key:i=>[...data.keys()][i],setItem:(k,v)=>data.set(k,v),getItem:k=>data.get(k)??null}
  const p=createProject()
  p.modules[1].system.serial='ABC'
  storeProject(storage,'My pair',p)
  storeProject(storage,'Archive',p)
  storeProject(storage,'Unsupported',{...p,version:99})
  assert.deepEqual(projectMatches(storage,'ABC',profile.id,'Archive'),[{name:'My pair',i:1,module:'Right speaker'}])
  assert.deepEqual(projectMatches(storage,'',profile.id),[])
  assert.deepEqual(projectMatches(storage,'AB',profile.id),[])
  assert.deepEqual(projectMatches(storage,'ABC','other'),[])
  p.modules[0].system.serial='ABC'
  assert.deepEqual(matches(p,'ABC',profile.id),[0,1])
})
