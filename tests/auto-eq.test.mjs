import test from 'node:test'
import assert from 'node:assert/strict'
import { Editor, createProject, applyCrossover, newFilter, link, readProject } from '../src/project.mjs'
import { newCrossover } from '../src/crossover.mjs'
import { magnitude, slots } from '../src/dsp.mjs'
import { defaultProfile as profile } from '../src/drivers.mjs'
import { transfer, designBank } from '../src/drivers/fusion.mjs'
import { eqSource, studyEQ, fitEQ, eqPreview } from '../src/auto-eq.mjs'

const options={count:2,maxQ:32,boost:6,cut:18}
const band={from:250,to:4000}
const peak=(gain,q,frequency=500)=>newFilter('PK',frequency,gain,q)
const near=(x,y,tolerance=.01)=>assert.ok(Math.abs(x-y)<tolerance,`${x} expected near ${y}`)

function example(filters=[],ci=1) {
  const p=createProject(), preset=p.presets[0], bank=preset.banks[0]
  const ctx={p,mod:p.modules[0],preset,bank,profile,ci,path:bank.paths[ci],pi:0,mi:0}
  const fn=transfer([{filters}],designBank)
  const points=Array.from({length:3841},(_,i)=>{
    const hz=20*2**(i/384)
    return [hz,85+magnitude(fn(hz)),null]
  })
  const asset={name:'Driver',m:0,c:ci,kind:'response',points,offset:0,position:'Axis',timed:false}
  p.assets.push(asset)
  return {ctx,asset,study:opts=>studyEQ(eqSource(ctx,asset),opts)}
}

test('median alignment leaves constant SPL alone, normalization edits only linked gains',async()=>{
  const {ctx,study}=example()
  const other=ctx.preset.banks[1].paths[1]
  link(ctx.preset,'trim',[ctx.path.id,other.id])
  const s=study()
  assert.deepEqual((await fitEQ(s,options)).filters,[])
  const {next,stats}=eqPreview(ctx,s,[],82-s.stats(s.current).pass)
  near(stats.pass,82)
  for (const b of next.presets[0].banks) {
    near(b.paths[1].trim,-3)
    assert.equal(b.paths[2].trim,0)
    assert.deepEqual(b.paths[1].filters,[])
  }
  assert.equal(ctx.path.trim,0)
})

test('refitting separates coincident broad and narrow peaks without spending extra slots',async()=>{
  const {ctx,study}=example([peak(3,1.2),peak(12,24)])
  const s=study(band)
  const first=await fitEQ(s,{...options,count:1,maxQ:4})
  near(first.filters[0].gain,-3.57,.05)
  const fit=await fitEQ(s,{...options,count:5})
  assert.equal(fit.filters.length,2)
  const [broad,narrow]=fit.filters
  near(broad.gain,-3,.03)
  near(broad.q,1.2,.03)
  near(narrow.gain,-12,.05)
  near(narrow.q,24,.2)
  const preview=eqPreview(ctx,s,fit.filters)
  assert.ok(preview.stats.rms<.01)
  assert.equal(preview.next.presets[0].banks[0].paths[1].trim,0)
  assert.equal(ctx.path.filters.length,0)
  const smooth=study({...band,smoothing:6})
  const smoothed=await fitEQ(smooth,{...options,count:1,maxQ:4})
  assert.ok(smoothed.filters[0].gain<first.filters[0].gain-.2)
  near(smooth.stats(smooth.current).mae,s.stats(s.current).mae)
})

test('either shelf can win the first section on its own side of the passband',async()=>{
  for (const [type,hz,gain] of [['LS',120,4],['HS',7000,-4]]) {
    const {study}=example([newFilter(type,hz,gain,Math.SQRT1_2)])
    const fit=await fitEQ(study(),{...options,count:1})
    assert.equal(fit.filters[0].type,type)
    near(fit.filters[0].gain,-gain,.04)
    assert.ok(fit.loss<.003)
  }
})

test('an assisted high-pass uses BW2 before and LR4 after the fixed stage, with the same fit band',async()=>{
  const {ctx,study}=example([newFilter('HP',2000,0,Math.SQRT1_2)],2)
  applyCrossover(ctx.p,0,[0],newCrossover([2000]))
  const full=study(),before=study({before:true})
  near(magnitude(full.target(2000)),-6.02)
  near(magnitude(before.target(2000)),-3.01)
  assert.equal(full.low,before.low)
  assert.ok(study({floor:-30}).low<before.low)
  for (const s of [full,before]) assert.deepEqual((await fitEQ(s,options)).filters,[])
})

test('measured-through baseline, inactive slots, crossover and links survive preview and undo',async()=>{
  const {ctx,asset,study}=example([peak(4,3)])
  const {p,bank,path,preset}=ctx
  path.inverted=true
  path.trim=-8
  path.filters=[{...peak(3,1),slot:2,enabled:false}]
  const right=preset.banks[1].paths[1]
  right.filters=[peak(3,1)]
  link(preset,'gain',[path.filters[0].id,right.filters[0].id])
  bank.paths[0].filters=[peak(4,3)]
  asset.baseline=structuredClone([bank.paths[0],path])
  applyCrossover(p,0,[0,1],newCrossover([2000]))
  const editor=new Editor(p),s=study({before:true})
  const fit=await fitEQ(s,options)
  assert.deepEqual(fit.filters.map(f=>f.slot),[1])
  near(fit.filters[0].gain,-4,.04)
  const draft=eqPreview(ctx,s,fit.filters)
  near(draft.stats.loss,fit.loss,.00001)
  const next=readProject(JSON.stringify(draft.next))
  const out=next.presets[0].banks[0].paths[1]
  assert.deepEqual(slots(out.filters).slice(1),slots(path.filters).slice(1))
  assert.deepEqual(next.presets[0].links,preset.links)
  assert.deepEqual(next.presets[0].banks[1],preset.banks[1])
  editor.commit(next)
  editor.undo()
  assert.equal(editor.current,p)
})

test('a deep dip remains visible when the combined correction reaches its boost budget',async()=>{
  const {ctx,study}=example([peak(-15,8,650),peak(-8,12,800)])
  const s=study(band)
  const fit=await fitEQ(s,{...options,boost:3,maxQ:5})
  const preview=eqPreview(ctx,s,fit.filters)
  assert.ok(preview.boost<=3.001 && preview.stats.dip< -6)
  assert.ok(fit.filters.every(f=>f.q<=5))
  assert.ok(fit.loss<fit.initial)
})

test('a high-Q boost near 20 Hz respects its limit between fitting samples',async()=>{
  const {ctx,study}=example([peak(-5,31,21)])
  const s=study()
  const fit=await fitEQ(s,{...options,boost:3,count:1})
  const {correction}=eqPreview(ctx,s,fit.filters)
  const peakDb=Math.max(...Array.from({length:2001},(_,i)=>magnitude(correction(20+i/1000))))
  assert.ok(peakDb>2.9 && peakDb<3.0001)
})
