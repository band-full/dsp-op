import { design, frequencyResponse, isLR4, magnitude, slots, sum, width } from './dsp.mjs'

const validHz = hz => Number.isFinite(hz) && hz>=20 && hz<=20000
export const subModes={target:'BW2 · natural',assist:'LR4 · one BW2'}
export const corrections={LP:'Extra low-pass',HP:'Extra high-pass',none:'No correction'}

// One boundary per adjacent pair of active outputs. Null means manual EQ.
export function newCrossover(frequencies,correction='LP') {
  return {
    edges:frequencies.map(hz=>hz===null?null:{hz,kind:'LR4',low:false,high:true}),
    sub:{mode:'off'},
    ...(frequencies.length===2?{correction}:{}),
  }
}

export const hasSplit = plan => !!plan && (plan.edges.some(Boolean) || plan.sub.mode!=='off')
export const correctionMode = plan => plan?.edges.length===2 && plan.edges.every(e=>e?.kind==='LR4')
  ? plan.correction??'HP' : null

// Keep a split only if both physical outputs still share the same boundary.
export function remapCrossover(plan,from,to) {
  if (to.length<2) return null
  const edges=to.slice(1).map((right,i)=>{
    const j=from.indexOf(to[i])
    return j>=0 && from[j+1]===right ? plan.edges[j] : null
  })
  return {...plan,edges,sub:to[0]===1?plan.sub:{mode:'off'}}
}

// A driver already shaped to BW2 needs only one electrical BW2 for acoustic LR4.
export function components(plan,profile,order=profile.outputs) {
  const {edges,sub}=plan
  if (!Array.isArray(edges) || !edges.length || !profile.outputs.includes(edges.length+1))
    throw new Error('Provide exactly one boundary between adjacent outputs.')
  const result=[]
  const add=(xo,channel,side,hz,mode)=>{
    if (!validHz(hz)) throw new Error('Crossover frequencies must be between 20 Hz and 20 kHz.')
    const bw={frequency:hz,q:Math.SQRT1_2,enabled:true,type:side}
    const final=mode==='LR4'||mode==='assist'?{frequency:hz,enabled:true,type:side+'4'}:bw
    result.push({channel,xo,final,
      fixed:mode==='target'?null:{...(mode==='assist'?bw:final),xo},
      target:mode==='target'||mode==='assist'?bw:null})
  }
  if (sub.mode!=='off') {
    if (order[0]!==1 || !Object.hasOwn(subModes,sub.mode)) throw new Error('Check the external subwoofer target.')
    if (sub.hz>=edges.find(Boolean)?.hz) throw new Error('The subwoofer handoff must be below the first split.')
    add('sub',1,'HP',sub.hz,sub.mode)
  }
  const mode=correctionMode(plan)
  if (mode!==null && !Object.hasOwn(corrections,mode)) throw new Error('Choose a three-way correction.')
  edges.forEach((edge,i)=>{
    if (edge===null) return
    const {hz,kind,low,high}=edge
    if (!['BW2','LR4'].includes(kind) || typeof low!=='boolean' || typeof high!=='boolean' ||
      (kind==='BW2' && (low||high))) throw new Error('Check the acoustic target and BW2 stages.')
    if (i && edges[i-1] && hz<=edges[i-1].hz) throw new Error('The second frequency must be higher than the first.')
    const xo='split'+(order[i]-1)
    add(xo,order[i],'LP',hz,low?'assist':kind)
    add(xo,order[i+1],'HP',hz,high?'assist':kind)
    // The opposite outer band gets the matching all-pass (LP4 + HP4).
    if (mode==='LP' || mode==='HP') {
      const side=i===0?'HP':'LP', outer=i===0?order[2]:order[0]
      if (mode===side) add(xo,outer,side,hz,'LR4')
      else add(xo,outer,'AP',hz,'AP')
    }
  })
  // Pack from the last slot backwards. In a band-pass bank, HP precedes LP.
  const end=Array(edges.length+2).fill(profile.channel+1)
  for (let i=result.length-1;i>=0;i--) {
    const {channel,fixed}=result[i]
    if (!fixed) continue
    end[channel]-=width(fixed)
    fixed.slot=end[channel]
  }
  return result
}

export function validateCrossover(bank,order,profile) {
  if (bank.xo && (!hasSplit(bank.xo) || bank.xo.edges.length!==order.length-1))
    throw new Error('The crossover must match the active output count.')
  const expected=bank.xo ? components(bank.xo,profile,order) : []
  for (const [c,path] of bank.paths.entries()) {
    const actual=path.filters.filter(f=>f.xo!==undefined)
    const needed=expected.filter(e=>e.channel===c && e.fixed)
    if (actual.length!==needed.length || needed.some(({fixed})=>
      !actual.some(f=>Object.entries(fixed).every(([k,v])=>f[k]===v))))
      throw new Error('Fixed sections must match the crossover at the end of the bank.')
  }
}

// Targets are ideal acoustic responses. Their only inputs are the split plan and sample rate.
export function acousticBands(plan,profile,order) {
  if (!plan) return []
  const parts=components(plan,profile,order)
  const model=filters=>{
    const rows=slots(filters).map(f=>design(f,profile.rate))
    return frequencyResponse([{rows,delay:0}],profile.rate)
  }
  return [...new Set(parts.map(p=>p.channel))].map(channel=>{
    const band=parts.filter(p=>p.channel===channel)
    const natural=band.map(p=>p.target).filter(Boolean)
    const final=band.map(p=>p.final)
    const highPass=final.find(f=>f.type.startsWith('HP'))
    const bass=natural.find(f=>f.type==='HP')
    const slopes=final.filter(f=>f.type!=='AP').map(f=>isLR4(f.type)?'LR4':'BW2')
    return {channel,label:[...new Set(slopes)].join(' + ')+' target',
      highPass:highPass?.frequency,upper:highPass?model(final.filter(f=>f.type.startsWith('LP'))):null,
      // Permit Auto EQ to retarget only the acoustic part of a handoff.
      bass:bass && {frequency:bass.frequency,before:model(natural.filter(f=>f!==bass)),
        final:model(band.flatMap(p=>p.target!==bass?[p.final]:p.fixed?[bass]:[]))},
      final:model(final),before:natural.length?model(natural):null}
  })
}

// Measure only the two splits. The external sub's intentional roll-off is separate.
export function splitDeviation(plan,profile) {
  if (correctionMode(plan)!=='none') return null
  const bands=acousticBands({...plan,sub:{mode:'off'}},profile)
  const response=sum(bands.map(b=>b.final))
  // Wide splits can have two dips away from the centre. Scan the full band
  // then refine the largest absolute deviation independently of plot resolution.
  let low=20,high=20000,hz=low,db=0
  for (let count=300;high/low>1+1e-10;count=20) {
    const ratio=(high/low)**(1/count)
    for (let i=0;i<=count;i++) {
      const f=low*ratio**i
      const level=magnitude(response(f))
      if (Math.abs(level)>Math.abs(db)) { hz=f; db=level }
    }
    low=Math.max(20,hz/ratio)
    high=Math.min(20000,hz*ratio)
  }
  return {hz,db,warning:Math.abs(db)>.5}
}

export function beforeCrossover(bank,channel,out=bank.paths[channel]) {
  return [bank.paths[0],{...out,filters:out.filters.filter(f=>!f.xo)}]
}
