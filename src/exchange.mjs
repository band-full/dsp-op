import { isLR4, hasGain, types, TAU, validateBiquad, filterImpulse, scaledResponse } from './dsp.mjs'
import { driverFor } from './drivers.mjs'
import { check, newFilter } from './project.mjs'

const number = '([+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?)'
function parameter(line, label) {
  const match = line.match(new RegExp(`\\b${label}\\s+${number}`, 'i'))
  check(match, `Missing or invalid ${label}.`)
  return Number(match[1])
}

export function readFilters(text,rate) {
  const filters = []
  for (const [i,line] of text.split(/\r?\n/).entries()) {
    if (!/^\s*Filter\s+\d+/i.test(line)) continue
    try {
      const match = line.match(/^\s*Filter\s+\d+\s*:\s*(ON|OFF)\s+(\S+)/i)
      check(match, 'Expected ON or OFF and a filter type.')
      const code = match[2].toUpperCase()
      if (code === 'NONE') continue
      const type = ({LSC:'LS',HSC:'HS',LPQ:'LP',HPQ:'HP'})[code] ?? code
      check(type!=='BQ' && Object.hasOwn(types,type), `Unsupported filter ${code}.`)
      const hz = parameter(line,'Fc')
      const gain = hasGain(type) ? parameter(line,'Gain') : 0
      let q = Math.SQRT1_2
      if (/\bQ\s/i.test(line)) q = parameter(line,'Q')
      else if (/\bBW\s/i.test(line)) {
        const w = TAU * hz / rate
        q = 0.5 / Math.sinh(Math.LN2 / 2 * parameter(line,'BW') * w / Math.sin(w))
      } else check(isLR4(type) || ['LP','HP'].includes(code), 'Expected Q or bandwidth in octaves.')
      filters.push({...newFilter(type,hz,gain,q), enabled: match[1].toUpperCase() === 'ON'})
    } catch (e) { throw new Error(`Line ${i+1} — ${e.message}`) }
  }
  check(filters.length, 'No supported filter entries found.')
  return filters
}

export function writeFilters(filters) {
  const lines = ['Filter Settings file', 'Equaliser: Generic']
  for (const f of filters) {
    check(f.type!=='BQ', 'Use SOS export for a bank with direct coefficients.')
    const code = ({LS:'LSC',HS:'HSC',HP:'HPQ',LP:'LPQ',HP4:'HPQ',LP4:'LPQ'})[f.type] ?? f.type
    for (let n=0; n<(isLR4(f.type)?2:1); n++) {
      const gain = hasGain(f.type) ? ` Gain ${f.gain} dB` : ''
      lines.push(`Filter ${lines.length-1}: ${f.enabled?'ON':'OFF'} ${code} Fc ${f.frequency} Hz${gain} Q ${isLR4(f.type)?Math.SQRT1_2:f.q}`)
    }
  }
  return lines.join('\n') + '\n'
}

// The sign choice applies only to five-value rows. An explicit a0 identifies SOS.
export function parseBiquads(text, format='standard') {
  check(['standard','feedback','sos'].includes(format), 'Choose a biquad format.')
  const numeric = new RegExp('^'+number+'$')
  const rows=[]
  let sosCount=0
  const lines=text.split(/\r?\n/).map(line=>line.trim()).filter(line=>line && !/^[*#;]/.test(line))
  if (lines.some(line=>line.includes('='))) {
    // Named blocks, optionally headed by "biquad1,". Keep the chosen sign convention.
    const values=lines.join(' ').replace(/\s*=\s*/g,'=').split(/[,;\s]+/).filter(Boolean)
    lines.length=0
    for (let i=0;i<values.length;) {
      if (/^biquad\d+$/i.test(values[i])) i++
      const keys=['b0','b1','b2','a1','a2']
      if (/^a0=/i.test(values[i+3])) keys.splice(3,0,'a0')
      const row=keys.map(key=>{
        const [name,value,extra]=values[i++]?.split('=')??[]
        check(name?.toLowerCase()===key && value && extra===undefined, `Expected ${key}= in biquad ${lines.length+1}.`)
        return value
      })
      lines.push(row.join(' '))
    }
  }
  for (const line of lines) {
    try {
      const tokens=line.split(/\s*[,;]\s*|\s+/)
      const sos=tokens.length===6
      check(tokens.length===5 || sos, 'Expected b0 b1 b2 a1 a2 or b0 b1 b2 a0 a1 a2.')
      const v=tokens.map(Number)
      check(tokens.every(s=>numeric.test(s)) && v.every(Number.isFinite), 'Use decimal numbers with a decimal point.')
      const a0=sos?v[3]:1
      check(a0!==0,'a0 cannot be zero.')
      const sign=!sos && format==='feedback'?-1:1
      const row=[v[0],v[1],v[2],sign*v.at(-2),sign*v.at(-1)].map(k=>k===0?0:k/a0)
      validateBiquad(row)
      rows.push(row)
      if (sos) sosCount++
    } catch (e) { throw new Error(`Biquad ${rows.length+1} — ${e.message}`) }
  }
  check(rows.length, 'Enter at least one biquad.')
  return {rows,sosCount}
}

export function readBiquads(text,format) {
  return parseBiquads(text,format).rows
}

export function formatBiquad([b0,b1,b2,a1,a2],format='standard',named=false) {
  const sign=format==='feedback'?-1:1
  const values={b0,b1,b2,...(format==='sos'?{a0:1}:{}),a1:sign*a1,a2:sign*a2}
  if (named) return Object.entries(values).map(([k,v])=>`${k} = ${v}`).join('\n')
  return Object.values(values).join(' ')
}

export function writeBiquads(filters,profile) {
  return driverFor(profile.id).dsp.designBank({filters}).rows.map(row=>formatBiquad(row,'sos')).join('\n')+'\n'
}

export function readTextData(text, fir = false) {
  const points = []
  for (const [i,raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim()
    if (!line || /^[*#;]/.test(line) || /^freq(?:uency)?\b/i.test(line)) continue
    const values = line.split(/\s*[,;]\s*|\s+/).map(value => value && Number(value))
    check(values.every(Number.isFinite) && (fir ? values.length === 1 : [2,3].includes(values.length)),
      `Check line ${i+1}. Use decimal points and ${fir?'one tap':'frequency, level and optional phase'} per line.`)
    points.push(fir ? values[0] : [values[0],values[1],values[2] ?? null])
  }
  check(points.length, 'No numeric data found.')
  return points
}

export function writeMeasurement(points) {
  return '* Frequency (Hz) SPL (dB) Phase (degrees)\n' +
    points.map(p => (p[2] === null ? p.slice(0,2) : p).join('\t')).join('\n') + '\n'
}

export function readWav(buffer) {
  const view = new DataView(buffer)
  const tag = i => String.fromCharCode(...new Uint8Array(buffer,i,4))
  const u32 = i => view.getUint32(i,true)
  const u16 = i => view.getUint16(i,true)
  check(buffer.byteLength >= 44 && tag(0)==='RIFF' && tag(8)==='WAVE', 'Expected a RIFF WAVE file.')
  let format, data, size
  for (let i=12; i+8<=buffer.byteLength;) {
    const length = u32(i+4)
    check(i+8+length <= buffer.byteLength, 'Truncated WAV chunk.')
    if (tag(i)==='fmt ' && length>=16) format=i+8
    if (tag(i)==='data') { data=i+8; size=length }
    i += 8 + length + (length%2)
  }
  check(format && data && size, 'WAV needs format and data chunks.')
  const type=u16(format), channels=u16(format+2), rate=u32(format+4)
  const step=u16(format+12), bits=u16(format+14), count=size/step
  check(((type===1 && [16,24,32].includes(bits)) || (type===3 && bits===32))
    && channels && step===channels*bits/8 && Number.isInteger(count) && count<=2097152,
    'Use PCM 16/24/32 or float32 WAV with at most 2,097,152 frames.')
  return { rate, channels, count, read(channel) {
    check(Number.isInteger(channel) && channel>=0 && channel<channels, 'Select an available WAV channel.')
    return Array.from({length:count}, (_,i) => {
      const k=data+i*step+channel*bits/8
      if (type===3) return view.getFloat32(k,true)
      if (bits===16) return view.getInt16(k,true)/32768
      if (bits===24) return (u16(k) + view.getInt8(k+2)*65536)/8388608
      return view.getInt32(k,true)/2147483648
    })
  }}
}

export function writeWav(samples,rate) {
  const view=new DataView(new ArrayBuffer(44 + samples.length*4))
  const tag = (i,s) => [...s].forEach((ch,n) => view.setUint8(i+n,ch.charCodeAt(0)))
  tag(0,'RIFF')
  tag(8,'WAVEfmt ')
  tag(36,'data')
  for (const [i,n] of [[4,view.byteLength-8],[16,16],[24,rate],[28,rate*4],[40,samples.length*4]])
    view.setUint32(i,n,true)
  for (const [i,n] of [[20,3],[22,1],[32,4],[34,32]]) view.setUint16(i,n,true)
  samples.forEach((x,i) => view.setFloat32(44+4*i,x,true))
  return view.buffer
}

function fft(re,im) {
  const n=re.length
  for (let i=0, j=0; i<n; i++) {
    if (i<j) {
      const x=re[i],y=im[i]
      re[i]=re[j]; im[i]=im[j]
      re[j]=x; im[j]=y
    }
    let bit=n>>1
    while (j & bit) { j^=bit; bit>>=1 }
    j^=bit
  }
  for (let width=2; width<=n; width*=2) {
    const half=width/2
    for (let k=0; k<half; k++) {
      const c=Math.cos(TAU*k/width), s=-Math.sin(TAU*k/width)
      for (let i=k; i<n; i+=width) {
        const j=i+half, x=c*re[j]-s*im[j], y=s*re[j]+c*im[j]
        re[j]=re[i]-x
        im[j]=im[i]-y
        re[i]+=x
        im[i]+=y
      }
    }
  }
}

const cache=new WeakMap()
const fftSize=count=>2**Math.ceil(Math.log2(Math.max(32768,count)))

export function peakTime(a) {
  if (!a.samples) return 0
  const cached=cache.get(a)
  if (cached?.peak!==undefined) return cached.peak
  let peak=0
  for (let i=1;i<a.samples.length;i++)
    if (Math.abs(a.samples[i])>Math.abs(a.samples[peak])) peak=i
  const ms=(peak-a.origin)*1000/a.rate
  cache.set(a,{...cached,peak:ms})
  return ms
}

// Rotate the time origin before the FFT so interpolation sees a short residual delay.
function spectrum(a,minSize=0) {
  const cached=cache.get(a)
  if (cached?.size>=minSize) return cached.raw
  const {samples,rate,origin}=a
  const n=fftSize(Math.max(minSize,samples.length))
  const re=new Float64Array(n), im=new Float64Array(n)
  for (let i=0;i<samples.length;i++) re[(i-origin+n)%n]=samples[i]
  fft(re,im)
  const raw=hz => {
    if (hz>rate/2) return null
    const ix=hz*n/rate, i=Math.floor(ix), t=ix-i
    const a=20*Math.log10(Math.max(1e-12,Math.hypot(re[i],im[i])))
    const b=20*Math.log10(Math.max(1e-12,Math.hypot(re[i+1],im[i+1])))
    const p=Math.atan2(im[i],re[i]), q=Math.atan2(im[i+1],re[i+1])
    return [a+t*(b-a),p+t*Math.atan2(Math.sin(q-p),Math.cos(q-p))]
  }
  cache.set(a,{...cached,size:n,raw})
  return raw
}

// Only for measurements without a directly usable sample sequence. Leave
// unknown bins silent and centre t=0 to retain the band-limited pre-response.
export function estimateImpulse(response,rate,end,recordings) {
  const waves=recordings.filter(a=>a.samples)
  // Pad both transforms for the full recording, even when inspecting only its attack.
  const n=fftSize(Math.max(2*end*rate+2,...waves.map(a=>2*a.samples.length*rate/a.rate)))
  for (const a of waves) spectrum(a,Math.ceil(n*a.rate/rate))
  const re=new Float64Array(n),im=new Float64Array(n)
  for (let i=0;i<=n/2;i++) {
    const z=response(i*rate/n)
    if (!z) continue
    // Conjugate and scale for the inverse, alternating signs for the half-period shift.
    const k=(i%2?-1:1)/n
    re[i]=z[0]*k
    if (i && i<n/2) {
      re[n-i]=re[i]
      im[i]=-z[1]*k
      im[n-i]=-im[i]
    }
  }
  fft(re,im)
  return {samples:re,rate,origin:n/2}
}

function interpolate(points, hz) {
  let l=0, r=points.length-1
  if (hz<points[l][0] || hz>points[r][0]) return null
  while (r-l>1) {
    const j=(l+r)>>1
    if (points[j][0]<hz) l=j
    else r=j
  }
  const [f,a,p]=points[l], [g,b,q]=points[r], t=(hz-f)/(g-f)
  const delta=(q-p)*TAU/360
  return [a+t*(b-a),p*TAU/360 + t*Math.atan2(Math.sin(delta),Math.cos(delta))]
}

export const hasPhase = a => a.kind !== 'response' ||
  (a.points.every(p=>p[2]!==null) && a.points.some(p=>p[2]!==0))

export function measurement(a, paths, profile) {
  const transfer = paths && driverFor(profile.id).dsp.transfer
  const before = paths && a.baseline && transfer(a.baseline)
  const after = paths && transfer(paths)
  const response=hz => {
    const point=a.samples?spectrum(a)(hz):interpolate(a.points,hz)
    if (!point) return null
    let [db,angle]=point
    if (after) {
      const [x,y]=after(hz), [u,v]=before ? before(hz) : [1,0]
      if (Math.hypot(u,v)<1e-6) return null
      db+=20*Math.log10(Math.hypot(x,y)/Math.hypot(u,v))
      angle+=Math.atan2(y,x)-Math.atan2(v,u)
    }
    const gain=10**(db/20)
    return [gain*Math.cos(angle),gain*Math.sin(angle)]
  }
  if (a.samples && !before && (!after || a.rate===profile.rate))
    response.impulse=end=>after?after.impulse(end,a):filterImpulse([],a.rate,0,end,a)
  return scaledResponse(response,10**(a.offset/20))
}
