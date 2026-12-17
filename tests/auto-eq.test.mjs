import test from 'node:test'
import assert from 'node:assert/strict'
import { Editor, createProject, applyCrossover, newFilter, link, readProject, setOutputs } from '../src/project.mjs'
import { newCrossover } from '../src/crossover.mjs'
import { magnitude, phase, slots } from '../src/dsp.mjs'
import { defaultProfile as profile } from '../src/drivers.mjs'
import { transfer, designBank, compile } from '../src/drivers/fusion.mjs'
import { eqSource, studyEQ, fitEQ, eqPreview } from '../src/auto-eq.mjs'

const options={count:2,boost:6,cut:18}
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
  const {ctx,study}=example([peak(3,1.2),peak(12,20)])
  const s=study(band)
  const first=await fitEQ(s,{...options,count:1,maxQ:4})
  assert.equal(first.filters[0].q,4)
  const fit=await fitEQ(s,{...options,count:5})
  assert.equal(fit.filters.length,2)
  const [broad,narrow]=fit.filters
  near(broad.gain,-3,.03)
  near(broad.q,1.2,.03)
  near(narrow.gain,-12,.05)
  near(narrow.q,20,.2)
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

test('without a resolved woofer model the upper split supplies the reference band',async()=>{
  const {ctx,asset,study}=example()
  applyCrossover(ctx.p,0,[0],newCrossover([800]))
  for (const point of asset.points) if (point[0]<350) point[1]-=12
  const full=study(),bass=study({from:40,to:250,before:true,smoothing:6})
  assert.deepEqual(full.source.reference,[400,800*Math.SQRT2])
  assert.ok(full.high>full.band[1] && bass.high<bass.band[0])
  near(full.anchor,85)
  near(bass.anchor,85)
  near(bass.stats(bass.current).mae,12)
  const fit=await fitEQ(bass,{...options,count:1})
  const preview=eqPreview(ctx,bass,fit.filters)
  near(preview.stats.level,85)
  near(preview.stats.pass,85,.5)
  near(preview.stats.loss,fit.loss)
  assert.equal(fit.filters[0].type,'LS')
  near(magnitude(preview.correction(50)),6,.1)
  near(eqPreview(ctx,bass,[],-3).stats.pass,82)
  near(study({reference:[40,250]}).anchor,73)
})

test('the CH3 sub and the woofer reference their own upper split',()=>{
  const {ctx,asset}=example()
  setOutputs(ctx.p,0,2,3,true)
  applyCrossover(ctx.p,0,[0],newCrossover([80,800]))
  const ref=ci=>eqSource({...ctx,ci,path:ctx.bank.paths[ci]},asset).reference
  assert.deepEqual(ref(3),[40,80*Math.SQRT2])
  assert.deepEqual(ref(1),[400,800*Math.SQRT2])
  assert.equal(ref(2),null)
})

function woofer() {
  const {ctx,asset,study}=example()
  applyCrossover(ctx.p,0,[0],newCrossover([800]))
  asset.offset=-85
  for (const point of asset.points) {
    const f=point[0]
    point[1]+=10*Math.log10((f*f+240**2/2)/(f*f+2*240**2))-10*Math.log10(1+(45/f)**4)
  }
  return {ctx,asset,study}
}

test('woofer analysis precedes fitting and rejects excess phase independently of delay and EQ',()=>{
  const {ctx,asset,study}=woofer()
  asset.baseline=[{filters:[]},{filters:[peak(5,2,260)]}]
  const original=transfer(asset.baseline)
  const turn=transfer([{filters:[newFilter('AP',95,0,24)]}],designBank)
  for (const point of asset.points) {
    const f=point[0]
    point[1]+=magnitude(original(f))
    point[2]=phase(original(f))+phase(turn(f))-360*f*.005
  }
  ctx.bank.paths[0].filters=[peak(3,3,200)]
  ctx.path.trim=-4
  const auto=study()
  assert.equal(auto.weightAt(95),0)
  assert.equal(auto.weightAt(200),1)
  near(auto.goal,45)
  near(auto.source.estimate.baffle,240)
  const lower=85-4-20*Math.log10(2)
  near(auto.anchor,lower+asset.offset)
  const overrides={targetLevel:85,bw2:80,from:120,to:550,smoothing:6}
  const manual=studyEQ(auto.source,overrides)
  assert.equal(manual.anchor,0)
  near(magnitude(manual.target(80)),-3.01)
  near(manual.source.estimate.rolloff,45)
  near(manual.source.estimate.level,lower)
  const right=studyEQ(eqSource(ctx,{...asset,offset:-84}),overrides)
  near(right.source.estimate.level,lower)
  near(right.stats(right.current).loss,manual.stats(manual.current).loss,1e-6)
  assert.equal(ctx.path.trim,-4)
})

test('automatic woofer EQ cuts the upper plateau and limits total boost across a dip',async()=>{
  const {ctx,asset,study}=woofer()
  const turn=transfer([{filters:[newFilter('AP',60,0,24)]}],designBank)
  for (const point of asset.points) {
    const f=point[0]
    if (f>38 && f<85) point[1]-=10
    point[2]=phase(turn(f))
  }
  const auto=study()
  near(auto.goal,45)
  near(auto.anchor,-20*Math.log10(2))
  assert.equal(auto.weightAt(60),0)
  assert.equal(auto.weightAt(42),1)
  const fit=await fitEQ(auto,options)
  const {correction}=eqPreview(ctx,auto,fit.filters)
  near(magnitude(correction(240)),-3.01,.1)
  for (let hz=39;hz<85;hz+=.25) assert.ok(magnitude(correction(hz))<=.001)

  // A higher target allows the modeled gain, without filling the 10 dB dip.
  const raised=studyEQ(auto.source,{targetLevel:auto.source.estimate.level+3})
  const next=await fitEQ(raised,options)
  const preview=eqPreview(ctx,raised,next.filters)
  near(magnitude(preview.fn(60))-magnitude(raised.target(60))-raised.anchor,-10,.1)
})

test('retargeting the acoustic BW2 preserves the fixed crossover stage',()=>{
  const {ctx,study}=woofer()
  const plan=newCrossover([800])
  plan.sub={mode:'assist',hz:80}
  applyCrossover(ctx.p,0,[0],plan)
  const s=study()
  near(magnitude(s.target(80)),-6.02)
  const before=studyEQ(s.source,{before:true,bw2:120})
  const full=studyEQ(s.source,{bw2:120})
  near(magnitude(before.target(120)),-3.01)
  near(magnitude(full.target(80))-magnitude(before.target(80)),-3.01)
  assert.equal(ctx.bank.xo.sub.hz,80)
})

test('one fit uses measured peaks and dips on top of the estimated woofer shape',async()=>{
  const {ctx,asset,study}=woofer()
  const peaks=transfer([{filters:[peak(6,10,300),peak(-4,7,500)]}],designBank)
  for (const point of asset.points) {
    const f=point[0]
    if (f>38 && f<48) point[1]-=15
    point[1]+=magnitude(peaks(f))
  }
  const s=study({before:true})
  assert.ok(s.weightAt(42)<.25)
  assert.equal(s.weightAt(300),1)
  assert.equal(s.weightAt(500),1)
  const fit=await fitEQ(s,{...options,count:4})
  const preview=eqPreview(ctx,s,fit.filters)
  near(preview.stats.loss,fit.loss)
  for (const hz of [300,500])
    near(magnitude(preview.fn(hz))-magnitude(s.target(hz)),s.anchor,.05)
  assert.ok(magnitude(preview.correction(42))<=0)
  assert.ok(preview.boost<=options.boost+.0001)
  assert.equal(preview.stats.level,s.anchor)
  assert.equal(preview.next.presets[0].banks[0].xo.sub.mode,'off')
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
  assert.equal(fit.filters[0].slot,1)
  near(fit.filters[0].gain,-4,.04)
  const draft=eqPreview(ctx,s,fit.filters)
  assert.ok(draft.stats.peak<.1)
  near(draft.stats.loss,fit.loss,.00001)
  const next=readProject(JSON.stringify(draft.next))
  const out=next.presets[0].banks[0].paths[1]
  const held=out.filters.filter(f=>!fit.filters.some(added=>added.slot===f.slot))
  assert.deepEqual(slots(held),slots(path.filters))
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

test('a narrow bass cut can use Q 20 and still respects the dB limit between samples',async()=>{
  const {ctx,study}=example([peak(5,31,21)])
  const s=study()
  const fit=await fitEQ(s,{...options,cut:3,count:1})
  assert.equal(fit.filters[0].q,20)
  const {correction}=eqPreview(ctx,s,fit.filters)
  const peakDb=Math.max(...Array.from({length:2001},(_,i)=>-magnitude(correction(20+i/1000))))
  assert.ok(peakDb>2.9 && peakDb<3.0001)
})

test('boost Q is limited to 8, or less for a long bass decay',async()=>{
  for (const [hz,q] of [[505,17],[25,12]]) {
    const {ctx,study}=example([peak(-5,q,hz)])
    const s=study(), {filters}=await fitEQ(s,{...options,count:1})
    const [f]=filters
    assert.ok(f.gain>0 && f.q<=8)
    if (hz===505) assert.equal(f.q,8)
    const [,,,a1,a2]=compile({filters}).rows[0]
    assert.ok(a1*a1<4*a2)
    const t60=-3/(profile.rate*Math.log10(Math.sqrt(a2)))
    assert.ok(t60<=.5)
    if (hz===25) assert.ok(f.q<8 && t60>.45)
    assert.throws(()=>eqPreview(ctx,s,[{...f,q:9}]),/Maximum Q/)
  }
})

test('edited boosts must meet T60 after quantization, including real poles',()=>{
  const {ctx,study}=example(),s=study()
  const preview=q=>eqPreview(ctx,s,[{...peak(6,q,20),slot:1}])
  preview(3.2)
  // The ideal pair is just inside the boundary. The Q8.24 pair takes 500.004 ms.
  assert.throws(()=>preview(3.21967),/500 ms/)
  assert.throws(()=>preview(.01),/500 ms/)
})
