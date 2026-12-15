import { slots, insert, magnitude, scaledResponse, hannAverage, TAU } from './dsp.mjs'
import { driverFor } from './drivers.mjs'
import { measurement } from './exchange.mjs'
import { acousticBands, beforeCrossover } from './crossover.mjs'
import { outputOrder } from './routing.mjs'
import { check, newFilter, draft, setValue, validate } from './project.mjs'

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
  const guide=acousticBands(bank.xo,profile,outputOrder(mod)).find(b=>b.channel===ci)
  const free=slots(path.filters,profile.channel).flatMap((f,i)=>f?[]:[i+1])
  const low=Math.max(20,asset.points?.[0][0]??0)
  const high=Math.min(20000,asset.points?.at(-1)[0]??asset.rate/2)
  return {profile,bank,ci,path,asset,guide,free,low,high}
}

// The work band always follows the final acoustic target, including in the
// view ahead of fixed sections. Exclude missing or non-invertible measurements.
export function studyEQ(source,{from=source.low,to=source.high,before=false,floor=-24,smoothing=0}={}) {
  const {profile,bank,ci,path,asset,guide}=source
  const final=guide?.final??flat
  const target=before?guide?.before??flat:final
  const response=out=>measurement(asset,before?beforeCrossover(bank,ci,out):[bank.paths[0],out],profile)
  const current=response(path)
  const bins=[],passband=[]
  const error=grid.map((hz,i)=>{
    if (hz<from || hz>to) return null
    const db=magnitude(final(hz))
    if (db<floor) return null
    const z=current(hz)
    if (!z) return null
    bins.push(i)
    if (db>=-3) passband.push(i)
    return magnitude(z)-magnitude(target(hz))
  })
  check(bins.length>=2,'No usable measurement in this band. Check the frequencies and target floor.')
  const radius=smoothing?density/smoothing:0
  const average=hannAverage(radius)
  const stride=Math.min(bins.length-1,Math.max(1,radius/8))
  const sample=bins.filter((_,j)=>j%stride===0)
  const work=new Float64Array(sample.length)
  function score(values) {
    for (let j=0;j<sample.length;j++) work[j]=radius?average(values,sample[j]):values[sample[j]]
    const level=median(work)
    let sum=0
    for (const v of work) sum+=Math.abs(v-level)
    return sum/work.length
  }
  function stats(fn) {
    const values=grid.map((hz,i)=>error[i]===null?null:magnitude(fn(hz))-magnitude(target(hz)))
    const level=median(Float64Array.from(bins,i=>values[i]))
    const residual=bins.map(i=>values[i]-level)
    const dip=Math.min(...residual)
    return {level,loss:score(values),mae:mean(residual.map(Math.abs)),rms:Math.sqrt(mean(residual.map(x=>x*x))),
      peak:Math.max(-dip,...residual),dip,dipHz:grid[bins[residual.indexOf(dip)]],
      pass:passband.length?mean(passband.map(i=>values[i])):null}
  }
  const low=grid[bins[0]], high=grid[bins.at(-1)]
  const central=passband.length?passband:bins
  const center=grid[central[central.length>>1]]
  const band=passband.length?[grid[passband[0]],grid[passband.at(-1)]]:null
  return {source,low,high,band,center,bins,error,score,target,current,response,stats}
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
  const {transfer}=driverFor(profile.id).dsp
  const electrical=transfer([paths[0],out])
  const peak=range(electrical).boost
  const result={next,fn,peak,stats:study.stats(fn)}
  if (trim!==undefined) return result
  const correction=correctionResponse(transfer,out,filters)
  const {boost,cut}=range(correction)
  return {...result,correction,boost:Math.max(0,boost),cut:Math.max(0,cut)}
}

const clamp=(v,lo,hi)=>Math.max(lo,Math.min(v,hi))

// Three-dimensional Nelder-Mead search in octaves, dB and log Q.
function refine(seed,evaluate) {
  const point=x=>({x,cost:evaluate(x)})
  const p=[point(seed),...seed.map((_,i)=>point(seed.map((v,j)=>v+(i===j?[.1,.5,.25][i]:0))))]
  const sort=()=>p.sort((a,b)=>a.cost-b.cost)
  for (let iteration=0;iteration<85;iteration++) {
    sort()
    const [best,mid,next,last]=p
    if (last.cost-best.cost<1e-8) break
    const center=seed.map((_,i)=>(best.x[i]+mid.x[i]+next.x[i])/3)
    const trial=k=>point(center.map((v,i)=>v+k*(v-last.x[i])))
    const r=trial(1)
    if (r.cost<best.cost) {
      const e=trial(2)
      p[3]=e.cost<r.cost?e:r
    } else if (r.cost<next.cost) p[3]=r
    else {
      const c=trial(r.cost<last.cost ? .5 : -.5)
      if (c.cost<Math.min(last.cost,r.cost)) p[3]=c
      else for (let i=1;i<4;i++) p[i]=point(p[i].x.map((v,k)=>(v+best.x[k])/2))
    }
  }
  sort()
  return p[0]
}

export async function fitEQ(study,{count,boost,cut,maxQ},progress=()=>{}) {
  const {source,bins,low,high,center,score,error}=study
  const {profile,free,path}=source
  const {compile,transfer}=driverFor(profile.id).dsp
  const cos=Float64Array.from(grid,hz=>Math.cos(TAU*hz/profile.rate))
  const sin2=Float64Array.from(grid,hz=>Math.sin(TAU*hz/profile.rate)**2)
  const unit=compile({...path,filters:[]}).rows[0][0]
  const applied=new Float64Array(grid.length)
  const values=error.slice()
  const filters=[]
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
    const [b0,b1,b2,a1,a2]=row
    const scale=first?unit*unit:1
    let left=NaN,mid=NaN,curve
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
        const peak=extremum(i-1,left,mid,total,probe)
        if (total>boost || total< -cut || peak>boost || peak< -cut) return Infinity
        left=mid
        mid=total
        if (error[i]!==null) values[i]=error[i]+total
      }
    }
    return save?0:score(values)
  }
  const coordinates=f=>[Math.log2(f.frequency),f.gain,Math.log2(f.q)]
  function filter(type,slot,[hz,gain,q]) {
    const lo=type==='HS'?center:low,hi=type==='LS'?center:high
    return {type,slot,enabled:true,frequency:clamp(2**hz,lo,hi),
      gain:clamp(gain,-cut,boost),q:clamp(2**q,profile.q[0],maxQ)}
  }
  function improve(f) {
    const make=x=>filter(f.type,f.slot,x)
    const {x,cost}=refine(coordinates(f),v=>evaluate(make(v)))
    return {filter:make(x),cost}
  }
  let loss=score(error)
  const initial=loss
  const minChange=.001 // Mean absolute error in dB per added section.
  for (const slot of free.slice(0,count)) {
    if (loss<minChange) break
    const level=median(Float64Array.from(bins,i=>error[i]+applied[i]))
    const gain=i=>level-error[i]-applied[i]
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
        const db=type==='PK'?gain(i):gain(edge)-gain(bins[bins.length>>1])
        for (const q of type==='PK'?[.7,2,6,16,maxQ]:[Math.SQRT1_2]) {
          for (const k of [1,.5,.25]) {
            const f=filter(type,slot,[Math.log2(hz),k*db,Math.log2(q)])
            const value=evaluate(f)
            if (value<cost) { seed=f; cost=value }
          }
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
