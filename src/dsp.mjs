export const types = {
  PK: 'Peak', LS: 'Low shelf', HS: 'High shelf',
  HP: 'High pass', LP: 'Low pass', HP4: 'High pass LR4', LP4: 'Low pass LR4',
  NO: 'Notch', AP: 'All pass', BQ: 'Biquad',
}
const gainTypes = ['PK', 'LS', 'HS']
export const hasGain = type => gainTypes.includes(type)
export const isLR4 = type => type === 'HP4' || type === 'LP4'
export const width = f => isLR4(f.type) ? 2 : 1
export const sectionLimit = (profile,channel) => channel ? profile.channel : profile.common
export const sections = filters => filters.reduce((n, f) => n + width(f), 0)

// Slots are physical biquad addresses, one-based. A hole always compiles to unity.
// Filters without explicit slots follow array order.
export function slots(filters, limit) {
  const rows = limit===undefined ? [] : Array(limit).fill(null)
  let next = 1
  for (const f of filters) {
    const start = f.slot ?? next
    next = start + width(f)
    if (!Number.isInteger(start) || start < 1 || (limit!==undefined && next > limit+1))
      throw new Error(`Choose a free run of ${width(f)} within the ${limit} sections.`)
    for (let i=start; i<next; i++) {
      if (rows[i-1]) throw new Error(`Section ${i} is occupied. LR4 needs two adjacent sections.`)
      rows[i-1] = f
    }
  }
  return rows
}

export function assignSlots(filters, limit) {
  const rows = slots(filters, limit)
  for (const f of filters) f.slot = rows.indexOf(f)+1
  return rows
}

export function insert(path, f, limit, slot) {
  const rows = assignSlots(path.filters, limit)
  const start = slot ?? rows.findIndex((v,i)=>!v && (width(f)===1 || rows[i+1]===null))+1
  if (!start) throw new Error(`No room in ${limit} sections. Free ${width(f)} adjacent section(s).`)
  f.slot = start
  if (slot != null) slots([...path.filters,f],limit)
  path.filters.push(f)
  path.filters.sort((a,b)=>a.slot-b.slot)
  return f
}

export const TAU = 2 * Math.PI
export const unity = [1, 0, 0, 0, 0]

// Standard order [b0,b1,b2,a1,a2], denominator 1 + a1·z⁻¹ + a2·z⁻².
// Design equations from https://www.w3.org/TR/audio-eq-cookbook/
export function design({ type, frequency, gain, q, coefficients, enabled }, rate) {
  if (!enabled) return unity
  if (type === 'BQ') return coefficients.slice()
  const w = TAU * frequency / rate
  const c = Math.cos(w)
  const a = Math.sin(w) / (2 * (isLR4(type) ? Math.SQRT1_2 : q))
  const A = hasGain(type) ? 10 ** (gain / 40) : 1
  const norm = (b0,b1,b2,a0,a1,a2) => [b0/a0,b1/a0,b2/a0,a1/a0,a2/a0]
  const basic = (b0,b1,b2) => norm(b0,b1,b2,1+a,-2*c,1-a)
  switch (type) {
    case 'HP': case 'HP4': return basic((1+c)/2, -1-c, (1+c)/2)
    case 'LP': case 'LP4': return basic((1-c)/2, 1-c, (1-c)/2)
    case 'NO': return basic(1,-2*c,1)
    case 'AP': return basic(1-a,-2*c,1+a)
    case 'PK': return norm(1+a*A,-2*c,1-a*A,1+a/A,-2*c,1-a/A)
    case 'LS': case 'HS': {
      const t = type === 'LS' ? 1 : -1
      const x = A+1, y = A-1, z = 2*Math.sqrt(A)*a
      return norm(A*(x-t*y*c+z), 2*A*(t*y-x*c), A*(x-t*y*c-z),
                  x+t*y*c+z, -2*(t*y+x*c), x+t*y*c-z)
    }
    default: throw new Error('Unsupported filter type.')
  }
}

// Strict Jury inequalities for both poles inside |z| < radius.
export const stable = ([,,,a1,a2],radius=1) =>
  Math.abs(a2) < radius*radius && radius*radius + a2 > radius*Math.abs(a1)

export function validateBiquad(row) {
  if (!Array.isArray(row) || row.length !== 5 || !Array.from(row).every(Number.isFinite))
    throw new Error('Expected five finite normalised biquad coefficients.')
  if (!stable(row)) throw new Error('Unstable poles. Check the feedback signs.')
}

// Keep the delay in the time origin so a fractional design delay stays exact.
// Always run from the first input sample, even when viewing only the decay.
export function filterImpulse(rows,rate,delay,end,source) {
  const origin=(source?.origin??0)-delay*rate
  const samples=new Float64Array(Math.max(0,Math.ceil(end*rate+origin)+1))
  if (source) {
    const n=Math.min(samples.length,source.samples.length)
    for (let i=0;i<n;i++) samples[i]=source.samples[i]
  } else samples[0]=1
  for (const [b0,b1,b2,a1,a2] of rows) {
    let s1=0,s2=0
    for (let i=0;i<samples.length;i++) {
      const x=samples[i],y=b0*x+s1
      s1=b1*x-a1*y+s2
      s2=b2*x-a2*y
      samples[i]=y
    }
  }
  return {samples,rate,origin}
}

export function stepResponse(impulse) {
  let value=0
  return impulse.map(x=>value+=x)
}

export function frequencyResponse(banks, rate) {
  const delay = banks.reduce((total, bank) => total + bank.delay, 0)
  const rows = banks.flatMap(bank => bank.rows).filter(row => row.some((k,i)=>k!==unity[i]))
  const response = hz => {
    const w = -TAU * hz / rate
    const c = Math.cos(w), s = Math.sin(w), c2 = c*c-s*s, s2 = 2*c*s
    let x = Math.cos(-TAU * hz * delay), y = Math.sin(-TAU * hz * delay)
    for (const [b0,b1,b2,a1,a2] of rows) {
      const r = b0 + b1*c + b2*c2, i = b1*s + b2*s2
      const u = 1 + a1*c + a2*c2, v = a1*s + a2*s2
      const d = u*u + v*v
      const re = (r*u + i*v) / d, im = (i*u - r*v) / d
      const next = x*re - y*im
      y = x*im + y*re
      x = next
    }
    return [x, y]
  }
  response.impulse=(end,source)=>filterImpulse(rows,rate,delay,end,source)
  return response
}

export const magnitude = ([x,y]) => 20 * Math.log10(Math.max(1e-12, Math.hypot(x,y)))
export const phase = ([x,y]) => Math.atan2(y,x) * 360 / TAU

// Half-height width in samples. Stop at data gaps and renormalise at each edge.
export function hannAverage(radius,confidence) {
  const weights=Float64Array.from({length:radius},(_,i)=>(1+Math.cos(Math.PI*i/radius))/2)
  return (db,center)=>{
    let weight=confidence?.[center]??1
    if (db[center]==null || !weight) return null
    let total=db[center]*weight
    for (const side of [-1,1]) {
      for (let j=1;j<radius;j++) {
        const value=db[center+side*j]
        if (value==null) break
        const w=weights[j]*(confidence?.[center+side*j]??1)
        total+=w*value
        weight+=w
      }
    }
    return total/weight
  }
}

export function scaledResponse(fn,k) {
  if (k===1) return fn
  const response=hz=>fn(hz)?.map(v=>v*k)??null
  if (fn.impulse) response.impulse=end=>{
    const trace=fn.impulse(end)
    for (let i=0;i<trace.samples.length;i++) trace.samples[i]*=k
    return trace
  }
  return response
}

export function sum(responses) {
  const response=hz=>{
    let x = 0, y = 0
    for (const fn of responses) {
      const z = fn(hz)
      if (!z) return null
      x += z[0]
      y += z[1]
    }
    return [x,y]
  }
  // The compiled output paths and acoustic targets share the device sample clock.
  if (responses.every(fn=>fn.impulse)) response.impulse=end=>{
    const traces=responses.map(fn=>fn.impulse(end))
    const origin=Math.max(...traces.map(t=>t.origin))
    const rate=traces[0].rate
    const samples=new Float64Array(Math.max(0,Math.ceil(end*rate+origin)+1))
    for (const trace of traces) {
      const start=Math.round(origin-trace.origin)
      for (let i=0;i<trace.samples.length;i++) samples[start+i]+=trace.samples[i]
    }
    return {samples,rate,origin}
  }
  return response
}
