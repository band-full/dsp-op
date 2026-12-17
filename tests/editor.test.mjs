import test from 'node:test'
import assert from 'node:assert/strict'
import profile from '../src/profiles/fusion.mjs'
import { magnitude, phase, sum, sections, design } from '../src/dsp.mjs'
import { encodeSection, transfer, compile, designBank, coefficientWord, coefficientBytes, commonEQBytes, samples } from '../src/drivers/fusion.mjs'
import { Editor, createProject, newFilter, setValue, fields, group, link, validate, changeType, applyCrossover } from '../src/project.mjs'
import { newCrossover } from '../src/crossover.mjs'

const close=(v,w,err=1e-8)=>assert.ok(Math.abs(v-w)<err,`${v} expected ${w}`)
const response=(type,bank)=>transfer([{filters:[newFilter(type,2000,3)]}],bank)

test('stereo workflow preserves linked delays, separate trims and duplicated presets',()=>{
  const e=new Editor(createProject({example:true}))
  const woofers=p=>p.presets[0].banks.map(b=>b.paths[1])
  const [l,r]=woofers(e.current)
  e.edit(p=>link(p.presets[0],'delay',[l.id,r.id]))
  e.edit(p=>setValue(p.presets[0],r.id,'trim',-1.5))
  e.edit(p=>setValue(p.presets[0],l.id,'delay',1))
  assert.deepEqual(woofers(e.current).map(x=>[x.trim,x.delay]),[[0,1],[-1.5,1]])
  e.edit(p=>p.presets[1]=structuredClone(p.presets[0]))
  e.edit(p=>setValue(p.presets[0],r.id,'delay',2))
  assert.equal(e.current.presets[1].banks[1].paths[1].delay,1)
  e.undo()
  assert.deepEqual(woofers(e.current).map(x=>x.delay),[1,1])
  e.redo()
  const restored=new Editor(JSON.parse(JSON.stringify(e.current)))
  assert.deepEqual(restored.current,e.current)
  restored.edit(p=>link(p.presets[0],'delay',[r.id]))
  restored.edit(p=>setValue(p.presets[0],r.id,'delay',3))
  assert.deepEqual(woofers(restored.current).map(x=>x.delay),[2,3])
})

test('crossovers link all four edges and preserve bypass and unrelated settings',()=>{
  const e=new Editor(createProject({example:true}))
  const preset=e.current.presets[0]
  const id=preset.banks[0].paths[1].filters.at(-1).id
  assert.equal(group(preset,id,'frequency').length,4)
  assert.throws(()=>e.edit(p=>setValue(p.presets[0],id,'frequency',1900)),/fixed/)
  e.edit(p=>applyCrossover(p,0,[0,1],newCrossover([1900])))
  for (const {paths} of e.current.presets[0].banks) {
    assert.equal(paths[1].filters.at(-1).frequency,1900)
    assert.equal(paths[2].filters.at(-1).frequency,1900)
    assert.equal(paths[1].filters[1].frequency,78)
  }
  assert.equal(preset.banks[0].paths[1].filters.at(-1).frequency,2000)
})

test('a type change retains compatible links and removes obsolete links',()=>{
  const e=new Editor(createProject())
  e.edit(p=>{
    for (const b of p.presets[0].banks) b.paths[1].filters.push(newFilter('PK'))
  })
  const ids=e.current.presets[0].banks.map(b=>b.paths[1].filters.at(-1).id)
  e.edit(p=>{
    link(p.presets[0],'gain',ids)
    link(p.presets[0],'frequency',ids)
    changeType(p.presets[0],ids[0],'LP4',profile)
  })
  const preset=e.current.presets[0]
  assert.deepEqual(group(preset,ids[0],'gain'),[ids[0]])
  assert.deepEqual(group(preset,ids[0],'frequency'),ids)
  assert.deepEqual(fields(preset.banks[0].paths[1].filters.at(-1)),['frequency','enabled'])
})

test('incompatible files and invalid edits do not change the current project or history',()=>{
  const e=new Editor(createProject({example:true}))
  const original=e.current
  for (const mutate of [
    p=>p.version=99,
    p=>p.modules[0].profile='unknown',
    p=>p.presets[0].links[0].ids.push('wrong'),
    p=>p.presets[0].banks[0].paths[0].filters.push(newFilter('LP')),
    p=>p.presets[0].banks[0].paths[1].filters[0].frequency=50000,
    p=>p.presets[0].banks[1].paths[1].delay=50,
    p=>p.presets[0].banks[1].paths[1].trim=NaN,
  ]) {
    assert.throws(()=>e.edit(mutate))
    assert.equal(e.current,original)
  }
  assert.throws(()=>e.reset({format:'unknown'}))
  assert.equal(e.current,original)
  assert.equal(e.undoStack.length,0)
})

test('profile counts complete LR4 pairs and disabled slots',()=>{
  const p=createProject({outputs:3,count:1,example:true})
  validate(p)
  assert.equal(p.presets[0].links.length,2)
  applyCrossover(p,0,[0],null)
  const [common,path]=p.presets[0].banks[0].paths
  common.filters=Array.from({length:9},()=>newFilter())
  path.filters=Array.from({length:13},()=>newFilter())
  p.presets[0].links=[]
  path.filters.push({...newFilter('HP4'),enabled:false})
  assert.equal(sections(path.filters),15)
  validate(p)
  common.filters.push(newFilter())
  assert.throws(()=>validate(p),/9 sections/)
  common.filters.pop()
  path.filters.push(newFilter())
  assert.throws(()=>validate(p),/15 sections/)
})

test('1.51 delay rounds to samples and phase changes accordingly',()=>{
  assert.equal(samples(1),94)
  assert.equal(samples(.016),2)
  assert.equal(samples(48),4500)
  const path={filters:[],delay:1}
  close(phase(transfer([path])(200)),-360*200*94/profile.rate)
  close(phase(transfer([path],designBank)(200)),-72)
})

test('LR4 has complementary responses and an inverted null',()=>{
  for (const bank of [compile,designBank]) {
    const low=response('LP4',bank),high=response('HP4',bank)
    for (const fn of [low,high]) close(magnitude(fn(2000)), -6.02059991,0.001)
    for (const hz of [20,200,1000,2000,3000,12000,20000]) close(magnitude(sum([low,high])(hz)),0,0.001)
    const inverted=transfer([{filters:[newFilter('HP4',2000)],inverted:true}],bank)
    assert.ok(magnitude(sum([low,inverted])(2000)) < -90)
  }
})

test('shelves, boost, notch, all pass and shared EQ use the intended gain and polarity',()=>{
  close(magnitude(response('PK')(2000)),3,.001)
  close(magnitude(response('LS')(0)),3,.001)
  close(magnitude(response('HS')(profile.rate/2)),3,.001)
  close(magnitude(response('AP')(540)),0,.001)
  assert.ok(magnitude(response('NO')(2000)) < -90)
  const common={filters:[newFilter('PK',1000,4)]}
  const out={filters:[{...newFilter('HP',2000),enabled:false}],trim:-2,inverted:true}
  close(magnitude(transfer([common,out])(1000)),2,.001)
  close(Math.abs(phase(transfer([out])(1000))),180)
})

test('FusionAmp checks signed words and rejects unstable poles at device precision',()=>{
  assert.equal(coefficientWord(2.5/2**24),3)
  assert.equal(coefficientWord(-3.5/2**24),-3)
  assert.equal(coefficientWord(-128),-2147483648)
  assert.throws(()=>coefficientWord(128),/range/)
  assert.throws(()=>compile({filters:[newFilter('HP',1)]}),/Unstable/)
})

test('half steps in the preview match the signed feedback words in the bank',()=>{
  const coefficients=[2.5/2**24,0,0,3.5/2**24,-2.5/2**24]
  const path={filters:[{type:'BQ',coefficients,enabled:true}]}
  const data=new DataView(coefficientBytes(path,1).buffer)
  const words=Array.from({length:5},(_,i)=>data.getInt32(i*4,true))
  assert.deepEqual(words,[0,0,3,3,-3])
  assert.deepEqual(compile(path).rows[0],[3,0,0,3,-3].map(n=>n/2**24))
  assert.deepEqual(designBank(path).rows[0],coefficients)
})

test('Standard denominator signs hold until FusionAmp encodes the section',()=>{
  const coefficients=[.25,.125,-.0625,-1.25,.375] // Poles at 0.5 and 0.75
  const path={filters:[{type:'BQ',coefficients,enabled:true}]}
  assert.deepEqual(design(path.filters[0],profile.rate),coefficients)
  assert.deepEqual(compile(path).rows,[coefficients])
  assert.throws(()=>compile({filters:[{type:'BQ',enabled:true,coefficients:[.25,.125,-.0625,1.25,-.375]}]}),/Unstable/)
  close(transfer([path])(0)[0],2.5)
  const encoded=[-.0625,.125,.25,-.375,1.25]
  assert.deepEqual(encodeSection(coefficients),encoded)
  const data=new DataView(coefficientBytes(path,1).buffer)
  assert.deepEqual(encoded.map((_,i)=>data.getInt32(i*4,true)/2**24),encoded)
  const [,,,a1,a2]=design(newFilter('LP',1000),profile.rate)
  assert.ok(a1<0 && a2>0)
})

test('FusionAmp encodes peak, low-pass and padding in physical order',()=>{
  const bytes=coefficientBytes({filters:[newFilter('PK',1000,3,1),newFilter('LP',1000)]},3)
  assert.equal(Buffer.from(bytes).toString('hex'),
    '7b13ef00df250ffedae40201ac070eff21daf001' +
    '2f4700005d8e00002f470000c69610ff804cee01' +
    '0000000000000000000000010000000000000000')
})

test('Common EQ uses the factory flat image for empty slots',()=>{
  const image=commonEQBytes({filters:[]})
  assert.equal(image.length,256)
  assert.deepEqual([...image.slice(252)],[255,255,0x5d,0x3e])
})

test('only the editor records saturate and round in the Common EQ bank',()=>{
  const path={filters:[
    newFilter('PK',1024.126,36,60),
    {...newFilter('LS',500,-40,.0001),enabled:false},
    {...newFilter('HS',5000,-2.6789,Math.SQRT1_2),slot:4},
    {type:'BQ',enabled:true,coefficients:[.25,.125,-.0625,-1.25,.375]},
  ]}
  const before=structuredClone(path)
  const image=commonEQBytes(path),view=new DataView(image.buffer)
  const metadata=i=>{
    const at=180+i*8
    return [image[at],view.getUint32(at+1,true)&0xffffff,view.getInt16(at+4,true),view.getInt16(at+6,true)]
  }
  assert.deepEqual(metadata(0),[128,102413,32767,32767])
  assert.deepEqual(metadata(1),[1,50000,1,-32768])
  assert.deepEqual(metadata(2),[128,20000,707,0])
  assert.deepEqual(metadata(3),[130,500000,707,-2679])
  assert.deepEqual(metadata(4),[0,100000,707,0])
  assert.deepEqual(path,before)
  assert.deepEqual(image.slice(0,180),coefficientBytes(before,9))
})
