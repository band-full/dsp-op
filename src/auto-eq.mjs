import { slots, insert, magnitude, phase, scaledResponse, hannAverage, design, frequencyResponse, stable, TAU } from './dsp.mjs'
import { driverFor } from './drivers.mjs'
import { measurement, hasPhase } from './exchange.mjs'
import { acousticBands, beforeCrossover } from './crossover.mjs'
import { outputOrder } from './routing.mjs'
import { check, newFilter, draft, setValue, validate } from './project.mjs'

export const defaultFloor=-24
export const maxCutQ=20, maxBoostQ=8, boostDecayMs=500
const qLimit=gain=>gain>0?maxBoostQ:maxCutQ
// A 60 dB decay is a factor of 0.001 in amplitude. Test the actual DSP poles.
const boostRadius=rate=>.001**(1000/(boostDecayMs*rate))
const density=192
const intervals=Math.ceil(density*Math.log2(1000))
const grid=Array.from({length:intervals+1},(_,i)=>20*1000**(i/intervals))
const flat=()=>[1,0]
const median=array=>{
  array.sort()
  return (array[array.length>>1]+array[(array.length-1)>>1])/2
}
const mean=a=>a.reduce((s,x)=>s+x,0)/a.length

// Estimate the peak frequency between log bins and evaluate the actual cascade there.
function extremum(i,left,mid,right,probe) {
  if (left<mid && mid>=right || left>mid && mid<=right) {
    const offset=(right-left)/(2*(2*mid-left-right))
    const db=probe(grid[i]*1000**(offset/intervals))
    return left<mid?Math.max(mid,db):Math.min(mid,db)
  }
  return mid
}

function range(fn) {
  const probe=hz=>magnitude(fn(hz))
  const db=grid.map(probe)
  const values=db.map((v,i)=>extremum(i,db[i-1],v,db[i+1],probe))
  return {boost:Math.max(...values),cut:-Math.min(...values)}
}

function correctionResponse(transfer,out,filters) {
  const base=filters.some(f=>f.slot===1)?{trim:out.trim,inverted:out.inverted}:{}
  const unity=transfer([{...base,filters:[]}])(0)[0]
  return scaledResponse(transfer([{...base,filters}]),1/unity)
}

export function eqSource({profile,bank,mod,ci,path},asset) {
  const order=outputOrder(mod)
  const guide=acousticBands(bank.xo,profile,order).find(b=>b.channel===ci)
  // With a sub on CH3, both the sub and the woofer have their own upper split.
  const index=order.indexOf(ci)
  const split=index===0 || (mod.subwoofer && index===1) ? bank.xo?.edges[index]?.hz : null
  const reference=split?[Math.max(20,split/2),Math.min(20000,split*Math.SQRT2)]:null
  const free=slots(path.filters,profile.channel).flatMap((f,i)=>f?[]:[i+1])
  const low=Math.max(20,asset.points?.[0][0]??0)
  const high=Math.min(20000,asset.points?.at(-1)[0]??asset.rate/2)
  const source={profile,bank,ci,path,asset,guide,free,low,high,reference}
  if (ci===1) {
    Object.assign(source,analyseWoofer(source))
    source.autoBW2=guide?.highPass?guide.bass?.frequency:source.estimate?.rolloff
  }
  return source
}

// On a logarithmic grid the minimum-phase integral is an odd convolution
// of log magnitude with 1/sinh(log frequency ratio). Extend the end levels.
function excessPhaseSteps(data,db) {
  const step=Math.log(1000)/intervals
  const kernel=Float64Array.from(grid,(_,j)=>
    step*Math.LN10/20*180/Math.PI**2 / Math.sinh((j+1)*step))
  const excess=data.map((z,i)=>{
    if (!z) return null
    let l=db[i],r=l,minimum=0
    for (let j=0;j<kernel.length;j++) {
      if (j<i) l=db[i-j-1]??l
      if (i+j+1<db.length) r=db[i+j+1]??r
      minimum+=(r-l)*kernel[j]
    }
    return phase(z)-minimum
  })
  // Remove propagation delay using the local median phase slope. A constant
  // offset or polarity change cancels in the adjacent differences.
  const slopes=excess.map((v,i)=>{
    if (v===null || excess[i-1]==null) return null
    const d=v-excess[i-1]
    return (d-360*Math.round(d/360))/(grid[i]-grid[i-1])
  })
  return slopes.map((s,i)=>{
    if (s===null) return 0
    const nearby=slopes.slice(Math.max(0,i-density/3),i+density/3+1).filter(x=>x!==null)
    return (s-median(Float64Array.from(nearby)))*(grid[i]-grid[i-1])
  })
}

// Estimate confidence before deriving a target. A dip must have shoulders
// on both sides, so the natural low-frequency roll-off is not a dip.
function confidence(db,steps) {
  const sweep=(i,r)=>{
    let sum=0
    for (let j=i-r+1;j<=i+r;j++) sum+=steps[j]??0
    return Math.abs(sum)
  }
  const jump=steps?.map((_,i)=>sweep(i,density/96))
  return db.map((v,i)=>{
    if (v===null) return 0
    let left=v,right=v
    for (let j=1;j<=density/3;j++) {
      left=Math.max(left,db[i-j]??v)
      right=Math.max(right,db[i+j]??v)
    }
    const depth=Math.min(left,right)-v
    const weight=depth>6?(6/depth)**2:1
    if (!steps) return weight
    // A broad excess-phase turn or an abrupt, poorly resolved jump.
    // Fade from 45° to 180° across 1/5 octave, or half that for a jump.
    let turn=sweep(i,Math.round(density/10))
    for (let j=i-density/24;j<=i+density/24;j++) turn=Math.max(turn,2*(jump[j]??0))
    return weight*clamp((180-turn)/135,0,1)
  })
}

function analyseWoofer({asset,bank,path,guide,profile}) {
  const driver=measurement(asset,[bank.paths[0],path].map(p=>({...p,filters:[]})),profile)
  const data=grid.map(driver)
  // Keep the acoustic reference in measurement units across plot offsets.
  const db=data.map(z=>z && magnitude(z)-asset.offset)
  const weights=confidence(db,hasPhase(asset)?excessPhaseSteps(data,db):null)
  const upper=guide?.upper??guide?.final??flat
  const points=[]
  for (const [i,hz] of grid.entries()) {
    if (weights[i] && magnitude(upper(hz))>=defaultFloor)
      points.push({hz,db:db[i],weight:weights[i]})
  }
  const estimate=fitWoofer(points)
  // Measure dips against the unfiltered driver, independently of confidence.
  const dips=estimate && db.map((v,i)=>v===null ? 0 :
    Math.max(0,estimate.level+wooferShape(grid[i],estimate.baffle,estimate.rolloff)-v))
  return {weights,estimate,dips}
}

// The lower baffle plateau defines 0 dB. Pressure doubles above the step.
function wooferShape(f,baffle,rolloff) {
  const f2=f*f,b2=baffle*baffle
  return 10*Math.log10((b2+2*f2)/(b2+f2/2)/(1+(rolloff/f)**4))
}

function fitWoofer(points) {
  if (points.length<3) return null
  const lo=Math.log2(points[0].hz),hi=Math.log2(points.at(-1).hz)
  const total=points.reduce((s,p)=>s+p.weight,0)
  // For fixed corners the weighted median minimises absolute error in dB.
  function evaluate([x,y]) {
    const baffle=2**clamp(x,lo,hi),rolloff=2**clamp(y,lo,hi)
    for (const p of points) p.level=p.db-wooferShape(p.hz,baffle,rolloff)
    points.sort((a,b)=>a.level-b.level)
    let weight=0
    const level=points.find(p=>(weight+=p.weight)>=total/2).level
    let sum=0
    for (const p of points) sum+=p.weight*Math.abs(p.level-level)
    return {baffle,rolloff,level,mae:sum/total}
  }
  const cost=x=>evaluate(x).mae
  let best=Infinity,seed
  for (let x=lo;x<=hi;x+=.5) for (let y=lo;y<=hi;y+=.5) {
    const loss=cost([x,y])
    if (loss<best) { best=loss; seed=[x,y] }
  }
  const {x}=refine(seed,[.1,.1],cost)
  // A corner outside the measurement cannot be inferred. Retain the
  // ordinary measured reference and allow a manual target in that case.
  return x.every(f=>f>lo && f<hi)?evaluate(x):null
}

function withBW2(target,frequency,rate) {
  const row=design({type:'HP',frequency,q:Math.SQRT1_2,enabled:true},rate)
  const hp=frequencyResponse([{rows:[row],delay:0}],rate)
  return hz=>{
    const [x,y]=target(hz),[u,v]=hp(hz)
    return [x*u-y*v,x*v+y*u]
  }
}

// The work band follows the final acoustic target, even ahead of fixed sections.
export function studyEQ(source,{from=source.low,to=source.high,before=false,floor=defaultFloor,smoothing=0,
  reference=source.reference,targetLevel,bw2,normalize=false}={}) {
  const {profile,bank,ci,path,asset,guide,estimate,weights}=source
  const goal=bw2??source.autoBW2
  const retarget=goal && goal!==guide?.bass?.frequency
  const base=retarget && guide?.bass?guide.bass:guide
  const acoustic=fn=>retarget?withBW2(fn,goal,profile.rate):fn
  const final=acoustic(base?.final??flat)
  const target=before?acoustic(base?.before??flat):final
  const referenceLevel=targetLevel??estimate?.level
  const fixedLevel=normalize || referenceLevel==null?null:referenceLevel+asset.offset
  if (fixedLevel!=null) reference=null
  const response=out=>measurement(asset,before?beforeCrossover(bank,ci,out):[bank.paths[0],out],profile)
  const current=response(path)
  const bins=[],passband=[]
  const refOnly=[]
  const boostLimit=new Float64Array(grid.length).fill(Infinity)
  const error=grid.map((hz,i)=>{
    const db=magnitude(final(hz))
    const fit=hz>=from && hz<=to && db>=floor
    const ref=reference?hz>=reference[0] && hz<=reference[1]:fit && db>=-3
    if (!fit && !ref) return null
    const z=current(hz)
    if (!z) return null
    const value=magnitude(z)-magnitude(target(hz))
    // Keep existing EQ and crossover in the prediction. Even a zero-weight
    // bin limits the combined boost of all new sections, including shelves.
    if (fit && fixedLevel!==null && source.dips?.[i]>0)
      boostLimit[i]=Math.max(0,fixedLevel-value-source.dips[i])
    if (weights?.[i]===0) return null
    if (ref) passband.push(i)
    if (!fit) {
      refOnly[i]=value
      return null
    }
    bins.push(i)
    return value
  })
  if (reference) check(passband.length>=2,'No usable measurement in the reference band. Adjust its limits.')
  check(bins.length>=2,'No usable measurement in this band. Check the frequencies and target floor.')
  // Freeze the measured level before fitting. A shelf must not move its own target.
  const weight=i=>weights?.[i]??1
  const mass=indices=>indices.reduce((s,i)=>s+weight(i),0)
  const passWeight=mass(passband)
  const passMean=values=>passband.reduce((s,i,j)=>s+weight(i)*values[j],0)/passWeight
  const anchor=fixedLevel??(reference?passMean(passband.map(i=>error[i]??refOnly[i])):null)
  const radius=smoothing?density/smoothing:0
  const average=hannAverage(radius,weights)
  const stride=Math.min(bins.length-1,Math.max(1,radius/8))
  const sample=bins.filter((_,j)=>j%stride===0)
  const sampleWeight=mass(sample),bandWeight=mass(bins)
  const work=new Float64Array(sample.length)
  function score(values,spill=0) {
    for (let j=0;j<sample.length;j++) work[j]=radius?average(values,sample[j]):values[sample[j]]
    const level=anchor??median(weights?work.slice():work)
    let sum=0
    for (let j=0;j<work.length;j++) sum+=weight(sample[j])*Math.abs(work[j]-level)
    // Outside the fit band the desired change in the reference is zero.
    return sum/sampleWeight+spill/bandWeight
  }
  function stats(fn) {
    const value=i=>magnitude(fn(grid[i]))-magnitude(target(grid[i]))
    const values=fn===current?error:error.map((v,i)=>v===null?null:value(i))
    let spill=0
    const pass=passband.map(i=>{
      if (values[i]!==null) return values[i]
      const db=value(i)
      spill+=weight(i)*Math.abs(db-refOnly[i])
      return db
    })
    const level=anchor??median(Float64Array.from(bins,i=>values[i]))
    const residual=bins.map(i=>values[i]-level)
    const dip=Math.min(...residual)
    return {level,loss:score(values,spill),mae:mean(residual.map(Math.abs)),rms:Math.sqrt(mean(residual.map(x=>x*x))),
      peak:Math.max(-dip,...residual),dip,dipHz:grid[bins[residual.indexOf(dip)]],
      pass:pass.length?passMean(pass):null}
  }
  const low=grid[bins[0]], high=grid[bins.at(-1)]
  const central=passband.length?passband:bins
  const center=clamp(estimate?.baffle??grid[central[central.length>>1]],low,high)
  const band=reference?[Math.max(source.low,reference[0]),Math.min(source.high,reference[1])]:
    passband.length?[grid[passband[0]],grid[passband.at(-1)]]:null
  const weightAt=weights && (hz=>weights[Math.round(Math.log10(hz/20)*intervals/3)])
  return {source,low,high,band,center,bins,error,score,target,current,response,stats,anchor,refOnly,goal,weightAt,boostLimit}
}

// A proposal edits only a draft. Normalisation is a separate linked trim edit.
export function eqPreview({p,pi,mi,ci,profile},study,filters,trim) {
  const next=draft(p)
  const preset=next.presets[pi],paths=preset.banks[mi].paths,out=paths[ci]
  if (trim!==undefined) setValue(preset,out.id,'trim',trim)
  else for (const {type,frequency,gain,q,slot} of filters)
    insert(out,newFilter(type,frequency,gain,q),profile.channel,slot)
  validate(next,false)
  const fn=study.response(out)
  const {transfer,compile}=driverFor(profile.id).dsp
  if (filters.length) {
    const {rows}=compile(out)
    for (const {slot,gain,q} of filters) {
      const limit=qLimit(gain)
      check(q<=limit,`Section ${slot} · Maximum Q for ${gain>0?'boost':'cut'} is ${limit}.`)
      if (gain>0) check(stable(rows[slot-1],boostRadius(profile.rate)),
        `Section ${slot} · Boost decay exceeds ${boostDecayMs} ms (−60 dB). Reduce Q or gain.`)
    }
  }
  const electrical=transfer([paths[0],out])
  const peak=range(electrical).boost
  const result={next,fn,peak,stats:study.stats(fn)}
  if (trim!==undefined) return result
  const correction=correctionResponse(transfer,out,filters)
  const {boost,cut}=range(correction)
  return {...result,correction,boost:Math.max(0,boost),cut:Math.max(0,cut)}
}

const clamp=(v,lo,hi)=>Math.max(lo,Math.min(v,hi))

// Nelder-Mead in log frequencies (woofer) or octaves, dB and log Q (EQ).
function refine(seed,steps,evaluate) {
  const n=seed.length
  const point=x=>({x,cost:evaluate(x)})
  const p=[point(seed),...seed.map((_,i)=>point(seed.map((v,j)=>v+(i===j?steps[i]:0))))]
  const sort=()=>p.sort((a,b)=>a.cost-b.cost)
  for (let iteration=0;iteration<85;iteration++) {
    sort()
    const best=p[0],next=p[n-1],last=p[n]
    if (last.cost-best.cost<1e-8) break
    const center=seed.map((_,i)=>{
      let sum=0
      for (let j=0;j<n;j++) sum+=p[j].x[i]
      return sum/n
    })
    const trial=k=>point(center.map((v,i)=>v+k*(v-last.x[i])))
    const r=trial(1)
    if (r.cost<best.cost) {
      const e=trial(2)
      p[n]=e.cost<r.cost?e:r
    } else if (r.cost<next.cost) p[n]=r
    else {
      const c=trial(r.cost<last.cost ? .5 : -.5)
      if (c.cost<Math.min(last.cost,r.cost)) p[n]=c
      else for (let i=1;i<=n;i++) p[i]=point(p[i].x.map((v,k)=>(v+best.x[k])/2))
    }
  }
  sort()
  return p[0]
}

export async function fitEQ(study,{count,boost,cut,maxQ=maxCutQ},progress=()=>{}) {
  const {source,bins,low,high,center,score,error,anchor,refOnly,boostLimit}=study
  const {profile,free,path}=source
  const {compile,transfer}=driverFor(profile.id).dsp
  const radius=boostRadius(profile.rate)
  const cos=Float64Array.from(grid,hz=>Math.cos(TAU*hz/profile.rate))
  const sin2=Float64Array.from(grid,hz=>Math.sin(TAU*hz/profile.rate)**2)
  const ceiling=boostLimit.map(limit=>Math.min(boost,limit))
  const unit=compile({...path,filters:[]}).rows[0][0]
  const applied=new Float64Array(grid.length)
  const values=error.slice()
  const filters=[]
  // A positive peak needs reliable support across a third of an octave.
  // Check the section response itself: a resonant shelf can peak away
  // from its nominal frequency.
  const supported=source.weights?.map((_,i)=>{
    for (let j=i-density/6;j<=i+density/6;j++)
      if (grid[j]>=low && grid[j]<=high && source.weights[j]<1) return false
    return true
  })
  let last=performance.now()
  async function pause() {
    if (performance.now()-last<20) return
    await new Promise(resolve=>setTimeout(resolve,0))
    progress(filters.length)
    last=performance.now()
  }
  // Existing filters and the channel trim are already in the measurement
  // prediction. In slot 1 retain only the ratio to the compiled empty slot.
  function evaluate(f,save=0) {
    const first=f.slot===1
    let row
    try {
      row=compile({filters:[{...f,slot:1}],trim:first?path.trim:0,inverted:first&&path.inverted}).rows[0]
    } catch { return Infinity }
    if (f.gain>0 && !stable(row,radius)) return Infinity
    const [b0,b1,b2,a1,a2]=row
    const scale=first?unit*unit:1
    let left=NaN,mid=NaN,curve,spill=0
    let prev=NaN,section=NaN
    const probe=hz=>{
      curve??=correctionResponse(transfer,path,[...filters.filter(other=>other.slot!==f.slot),f])
      return magnitude(curve(hz))
    }
    for (let i=0;i<grid.length;i++) {
      const a=((b0+b2)*cos[i]+b1)**2+(b0-b2)**2*sin2[i]
      const b=((1+a2)*cos[i]+a1)**2+(1-a2)**2*sin2[i]
      const delta=10*Math.log10(a/(b*scale))
      const total=applied[i]+delta
      if (save) applied[i]+=save*delta
      else {
        if (section>0 && prev<section && section>=delta && supported?.[i-1]===false) return Infinity
        prev=section
        section=delta
        const peak=extremum(i-1,left,mid,total,probe)
        if (total>ceiling[i] || total< -cut || peak>ceiling[i-1] || peak< -cut) return Infinity
        left=mid
        mid=total
        if (error[i]!==null) values[i]=error[i]+total
        else if (refOnly[i]!==undefined) spill+=(source.weights?.[i]??1)*Math.abs(total)
      }
    }
    return save?0:score(values,spill)
  }
  const coordinates=f=>[Math.log2(f.frequency),f.gain,Math.log2(f.q)]
  function filter(type,slot,[hz,gain,q]) {
    const lo=type==='HS'?center:low,hi=type==='LS'?center:high
    return {type,slot,enabled:true,frequency:clamp(2**hz,lo,hi),
      gain:clamp(gain,-cut,boost),q:Math.min(2**q,maxQ,qLimit(gain))}
  }
  function improve(f) {
    const make=x=>filter(f.type,f.slot,x)
    const {x,cost}=refine(coordinates(f),[.1,.5,.25],v=>evaluate(make(v)))
    return {filter:make(x),cost}
  }
  let loss=score(error)
  const initial=loss
  const minChange=.001 // Mean absolute error in dB per added section.
  for (const slot of free.slice(0,count)) {
    if (loss<minChange) break
    const level=anchor??median(Float64Array.from(bins,i=>error[i]+applied[i]))
    const gain=i=>level-error[i]-applied[i]
    const shelfBase=anchor===null?gain(bins[bins.length>>1]):0
    // Probe broad shapes across the band, including both shelves. Local
    // extrema also seed narrow peaks that would fall between grid probes.
    const probes=new Set([bins[0],bins.at(-1)])
    for (let j=0;j<bins.length;j+=density/4) probes.add(bins[j])
    const peaks=bins.filter((i,j)=>j>0 && j<bins.length-1 &&
      (gain(i)-gain(bins[j-1]))*(gain(i)-gain(bins[j+1]))>0)
    peaks.sort((a,b)=>Math.abs(gain(b))-Math.abs(gain(a)))
    for (const i of peaks.slice(0,12)) probes.add(i)
    let best=null
    for (const type of ['PK','LS','HS']) {
      let seed,cost=loss
      for (const i of probes) {
        const hz=grid[i]
        if (type==='LS' && hz>center || type==='HS' && hz<center) continue
        const edge=type==='LS'?bins[0]:bins.at(-1)
        const db=type==='PK'?gain(i):gain(edge)-shelfBase
        for (const q of type==='PK'?[.7,2,6,16,maxCutQ]:[Math.SQRT1_2]) {
          for (const k of [1,.5,.25]) {
            const f=filter(type,slot,[Math.log2(hz),k*db,Math.log2(q)])
            const value=evaluate(f)
            if (value<cost) { seed=f; cost=value }
          }
          if (q>=Math.min(maxQ,qLimit(db))) break
        }
        await pause()
      }
      if (!seed) continue
      const result=improve(seed)
      if (result.cost<(best?.cost??loss)) best=result
      await pause()
    }
    if (!best || loss-best.cost<minChange) break
    filters.push(best.filter)
    evaluate(best.filter,1)
    loss=best.cost
    // Block coordinate descent on the complete cascade, never on a frozen
    // residual from an earlier step. Only this proposal's sections can move.
    for (let sweep=0;filters.length>1 && sweep<6;sweep++) {
      const start=loss
      for (const [i,f] of filters.entries()) {
        evaluate(f,-1)
        const result=improve(f)
        if (result.cost<loss) { filters[i]=result.filter; loss=result.cost }
        evaluate(filters[i],1)
        await pause()
      }
      if (start-loss<.0001 || loss<.0001) break
    }
  }
  return {filters,initial,loss}
}
