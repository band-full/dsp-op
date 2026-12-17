import { design, frequencyResponse, slots, stable, unity } from '../dsp.mjs'
import fusion from '../profiles/fusion.mjs'

const scale=2 ** fusion.fractionalBits
export function coefficientWord(value) {
  const word = Math.round(value * scale)
  if (!Number.isFinite(word) || word < -2147483648 || word > 2147483647)
    throw new Error('Coefficient exceeds signed Q8.24 range.')
  return word
}
export const coefficientValue = word => word / scale

const {attackMs,releaseMs,releaseOffsetMs,minTimeCoefficient,maxTimeCoefficient}=fusion.limiter
const minReadback=coefficientValue(coefficientWord(minTimeCoefficient))
const within=(n,l,h)=>Number.isFinite(n) && n>=l && n<=h

export function validLimiter({amp,bridged,limiters}) {
  return Number.isInteger(amp) && !!fusion.limiter.amps[amp] && typeof bridged==='boolean' &&
    Array.isArray(limiters) && limiters.length===fusion.outputs.length && limiters.every(validLimiterBank)
}

export function validLimiterBank(l) {
  const {maxThreshold,maxCoefficient,load,loadScale,powerStep}=fusion.limiter
  return l && within(l.threshold,0,maxThreshold) && [l.attack,l.release].every(n=>within(n,0,maxCoefficient)) &&
    within(l.ohms,...load) && Number.isInteger(l.ohms*loadScale) &&
    (l.watts===undefined || within(l.watts,0,255*powerStep) && l.watts%powerStep===0)
}

export const limiter={
  comparison({ohms,watts,threshold,attack,release}) {
    const stored=[threshold,attack,release].map(v=>coefficientValue(coefficientWord(v)))
    return [ohms,watts,...stored]
  },
  // Threshold units per volt RMS. Do not infer the power stage from output count.
  scale(amp,bridged,ch) {
    const rmsScale=10*Math.SQRT1_2
    const {amplifiers,tweeter,highGainAmps,highGain,gain,reference}=fusion.limiter
    if (ch===3) return tweeter.scale/tweeter.gain/tweeter.reference*rmsScale
    if (!amp || !amplifiers[amp]) return null
    const [,a,b]=amplifiers[amp]
    const special=ch===1 && !bridged && highGainAmps.includes(amp)
    return a / (special?highGain:gain) / (bridged?2:1) / (reference*b) * rmsScale
  },
  threshold(volts,scale) {
    if (!scale) throw new Error('Choose an amplifier for this output.')
    if (!Number.isFinite(volts) || volts<0 || volts>fusion.limiter.maxThreshold/scale)
      throw new Error('Maximum voltage is '+(fusion.limiter.maxThreshold/scale)+' V RMS. Check the threshold.')
    return volts*scale
  },
  coefficient(key,ms) {
    const attack=key==='attack'
    const duration=attack?ms:ms-releaseOffsetMs
    if (duration<=0) return minTimeCoefficient
    const c=1-(attack?attackMs:releaseMs)/duration
    return Math.max(minTimeCoefficient,Math.min(maxTimeCoefficient,c))
  },
  ms(key,c) {
    // The device word for the lower endpoint decodes just below 0.9.
    if (c<minReadback || c>maxTimeCoefficient) return null
    return key==='attack' ? attackMs/(1-c) : releaseOffsetMs+releaseMs/(1-c)
  },
  values({amp,bridged,limiters},ch) {
    const {threshold,attack,release,watts}=limiters[ch-1]
    const {ohms}=limiters[bridged && ch===2?0:ch-1]
    const scale=this.scale(amp,bridged,ch)
    const volts=scale?threshold/scale:null
    const power=scale && ohms>0?volts**2/ohms:null
    const target=power!=null && watts!=null?Math.sqrt(watts*ohms)*scale:null
    const mismatch=target!=null && (threshold>fusion.limiter.maxThreshold || coefficientWord(target)!==coefficientWord(threshold))
    return {scale,ohms,volts,power,watts,mismatch,
      attack:this.ms('attack',attack),release:this.ms('release',release)}
  },
}

export function encodeSection([b0,b1,b2,a1,a2]) {
  return [b2,b1,b0,-a2,-a1]
}

export const samples = ms => Math.round(ms * fusion.rate / 1000)
// The signed mixer discards the low bits, including for negative weights.
export const mixWord = n => Math.floor(n*fusion.mixScale)/fusion.mixScale

export function designBank(path,limit=fusion.channel) {
  const layout = slots(path.filters,limit)
  while (layout.length > 1 && !layout.at(-1)) layout.pop()
  const rows = layout.map(f => f ? design(f, fusion.rate) : unity)
  const multiplier = (path.inverted ? -1 : 1) * 10 ** ((path.trim ?? 0) / 20)
  rows[0] = rows[0].map((v, i) => i < 3 ? v * multiplier : v)
  return {rows, delay:(path.delay ?? 0) / 1000}
}

// Use the same signed words for the preview, stability check and byte comparison.
export function sectionWords(row) {
  const words = encodeSection(row).map(coefficientWord)
  const [b2,b1,b0,a2,a1] = words.map(coefficientValue)
  const decoded = [b0,b1,b2,-a1,-a2]
  if (!stable(decoded)) throw new Error('Unstable poles after Q8.24 rounding.')
  return {words, decoded}
}

export function compile(path,limit) {
  const rows = designBank(path,limit).rows.map(row => sectionWords(row).decoded)
  return {rows, delay:samples(path.delay ?? 0) / fusion.rate}
}

export const transfer = (paths, bank = compile) => frequencyResponse(
  paths.map(path=>bank(path.bypass && paths.length>1?{filters:[]}:path)), fusion.rate)

// Emit complete, padded section coefficients for byte-level comparison.
// A channel uses two LR4 rows even when the crossover is bypassed.
export function coefficientBytes(path, count) {
  const { rows } = designBank(path,count)
  const data = new DataView(new ArrayBuffer(count * 20))
  for (let i = 0; i < count; i++) {
    const {words} = sectionWords(rows[i] ?? unity)
    for (const [j, word] of words.entries())
      data.setInt32(i * 20 + j * 4, word, true)
  }
  return new Uint8Array(data.buffer)
}

// Common EQ stores DSP words and a separate, less precise editor record.
const defaultHz=[50,100,200,500,1000,2000,5000,10000,16000]
export function commonEQBytes(path) {
  const image=new Uint8Array(256), view=new DataView(image.buffer)
  const coefficients=coefficientBytes(path,fusion.common)
  image.set(coefficients)
  const {digits,gain,q}=fusion.commonParams
  const word=(v,[lo,hi])=>Math.round(Math.max(lo,Math.min(hi,v))*10**digits)
  for (const [i,f] of slots(path.filters,fusion.common).entries()) {
    // Empty slots use factory flat settings. Raw biquads have no editable equivalent.
    const filter=f?.type==='BQ'?null:f
    const at=coefficients.length+8*i
    const type={PK:0,LS:1,HS:2}[filter?.type??'PK']
    const hz=Math.round((filter?.frequency??defaultHz[i])*100)
    image.set([type | ((!f || filter?.enabled)?128:0),hz,hz>>>8,hz>>>16],at)
    view.setInt16(at+4,word(filter?.q??Math.SQRT1_2,q),true)
    view.setInt16(at+6,word(filter?.gain??0,gain),true)
  }
  image.fill(0xff,252,254)
  view.setUint16(254,eqCRC(image),true)
  return image
}

export function eqCRC(image) {
  let crc=0xffff
  for (const byte of image.subarray(0,254)) {
    crc^=byte<<8
    for (let bit=0;bit<8;bit++) crc=((crc<<1) ^ (crc&0x8000?0x1021:0)) & 0xffff
  }
  return crc
}

// Edit exactly one representation. Values formatted for display never pass
// back through the encoder on unrelated edits or when importing a USB snapshot.
export function editLimiter(model,ch,key,value) {
  const l=model.limiters[ch-1]
  if (key==='power' || key==='volts') {
    const {scale,ohms}=limiter.values(model,ch)
    l.threshold=limiter.threshold(key==='volts'?value:Math.sqrt(value*ohms),scale)
  } else if (key==='attackMs' || key==='releaseMs') {
    const name=key==='attackMs'?'attack':'release'
    l[name]=limiter.coefficient(name,value)
  } else l[key]=value
}
