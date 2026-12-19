import { driverFor, profileFor } from './drivers.mjs'

export const activeCount = module => module.system.channels
// Keep paths and measurements in output order. Only the acoustic layout can rotate.
export const bandOrder=(count,subwoofer)=>count===3 && subwoofer?[3,1,2]:Array.from({length:count},(_,i)=>i+1)
export const outputOrder=mod=>bandOrder(activeCount(mod),mod.subwoofer)
export const sameLayout=(a,b)=>activeCount(a)===activeCount(b) && (activeCount(a)!==3 || !!a.subwoofer===!!b.subwoofer)
export const defaultNames = (count,subwoofer) => count===3 ?
  subwoofer?['Woofer','Tweeter','Subwoofer']:['Woofer','Midrange','Tweeter'] :
  count===2 ? ['Woofer','Tweeter'] : ['Woofer']
export const outputName = (module,c) => c===0?'Common EQ':
  module.outputs[c-1] || defaultNames(Math.max(c,activeCount(module)),module.subwoofer)[c-1]
export const activeNames = module => module.outputs.slice(0,activeCount(module)).map((_,i)=>outputName(module,i+1))

export const channelNumbers=mod=>profileFor(mod).layouts[mod.system.native][mod.system.channels]
export const mixerEnabled=(profile,system)=>Object.keys(profile.mixerRequires).every(k=>system[k])
const stereoPair=source=>source==='Left'?[1,0]:source==='Right'?[0,1]:[.5,.5]

export function systemSettings(profile,count) {
  return {...profile.systemDefaults,serial:'',native:count,channels:count,
    limiters:profile.outputs.map(()=>({...profile.limiter.defaults}))}
}

export function initialRouting(profile,index,count) {
  const source=count===1 || index>1?'L + R':profile.sources[index]
  return {input:profile.inputs[0],source,...profile.presetDefaults,mix:profile.outputs.map(()=>stereoPair(source))}
}

const within=(n,l,h)=>Number.isFinite(n) && n>=l && n<=h
export function supportsOutputs(profile,native,channels) {
  return Number.isInteger(native) && Number.isInteger(channels) && !!profile.layouts[native]?.[channels]
}

export function validateSystem(module,profile) {
  const s=module.system
  if (module.subwoofer!==undefined && typeof module.subwoofer!=='boolean' || !s || typeof s.serial!=='string' || s.serial.length>64 ||
    ['softclip','detect',...Object.keys(profile.mixerRequires)].some(k=>typeof s[k]!=='boolean') ||
    !supportsOutputs(profile,s.native,s.channels) || s.channels>module.outputs.length ||
    ['last','wakeOnLine','fanEnabled'].some(k=>s[k]!==undefined && typeof s[k]!=='boolean') ||
    (s.standbyMode!==undefined && (!Number.isInteger(s.standbyMode) || !profile.standbyModes[s.standbyMode])))
    throw new Error('Check the module identity, output count and routing options.')
  if (!within(s.startup,...profile.volume) ||
    !Number.isInteger(s.standby) || s.standby<profile.standby[0] || s.standby>profile.standby[1])
    throw new Error(`Start-up volume must be within ${profile.volume.join(' to ')} dB and standby within ${profile.standby.join('–')} minutes.`)
  for (const [key,{label,choices}] of Object.entries(profile.moduleOptions))
    if (s[key]!==undefined && (!Number.isInteger(s[key]) || !choices[s[key]]))
      throw new Error('Check the '+label.toLowerCase()+'.')
  if (!driverFor(profile.id).dsp.validLimiter(s)) throw new Error('Limiter settings require a supported amplifier, load and valid coefficients.')
}

export function validateRouting(module,bank,profile) {
  if (bank.volumeOffset!==undefined && !within(bank.volumeOffset,...profile.presetOffset))
    throw new Error('Preset volume offset is out of range.')
  for (const key of Object.keys(profile.presetFlags))
    if (bank[key]!==undefined && typeof bank[key]!=='boolean') throw new Error('Invalid preset flag.')
  if (!profile.inputs.includes(bank.input) || !profile.sources.includes(bank.source) ||
    (bank.source==='Analog' && !profile.analogInputs.includes(bank.input)) ||
    (bank.source==='User mixer' && !mixerEnabled(profile,module.system)))
    throw new Error('Check the input and user mixer options in Config.')
  if (!Array.isArray(bank.mix) || bank.mix.length!==profile.outputs.length ||
    bank.mix.some(pair=>!Array.isArray(pair) || pair.length!==2 || !pair.every(n=>within(n,-1,1))))
    throw new Error('Mixer weights must be between −1 and +1.')
}

// A unit test signal can feed L, R or both. The EQ view bypasses routing.
export function routeGain(module,bank,channel,signal,preview=true) {
  if (signal==='eq' || profileFor(module).analogInputs.includes(bank.input)) return 1
  let pair=bank.source==='User mixer' ? bank.mix[channel-1] : stereoPair(bank.source)
  if (preview) pair=pair.map(driverFor(module.profile).dsp.mixWord)
  return signal==='left' ? pair[0] : signal==='right' ? pair[1] : pair[0]+pair[1]
}

export function resetMixer(project,index,warnings) {
  const mod=project.modules[index]
  if (mixerEnabled(profileFor(mod),mod.system)) return
  for (const preset of project.presets) {
    const bank=preset.banks[index]
    if (bank.source==='User mixer') {
      bank.source='L + R'
      warnings?.push(preset.name+' · User mixer will switch to L + R. Weights are retained.')
    }
  }
}
