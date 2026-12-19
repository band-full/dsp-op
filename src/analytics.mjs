import { correctionMode } from './crossover.mjs'

// Only the production page installs the tag. Never pass project data, file
// names, USB descriptors, serials or exception text as event parameters.
export function track(name,params={}) {
  try { globalThis.gtag?.('event',name,params) }
  catch { /* Analytics must not interrupt editing or device I/O. */ }
}

export function trackDevice(name,info,params={}) {
  if (info) params={...params,module_model:info.model,module_firmware:info.firmware}
  track(name,params)
}

export function trackConnection(method,result,info) {
  trackDevice('device_connect',info,{connect_method:method,dsp_result:result})
}

export function trackMeasurement(kind,filename) {
  if (kind!=='impulse' && kind!=='response') return
  const format=kind==='impulse'?'wav':filename.match(/\.(txt|csv|frd)$/i)?.[1].toLowerCase()??'text'
  track('measurement_import',{measurement_format:format})
}

export function trackCrossover(name,plan) {
  const stages=plan?.edges.map(e=>e?.kind??'manual')??['manual']
  const correction=correctionMode(plan)
  if (correction) stages.push(correction)
  track(name,{crossover_topology:stages.join('_'),subwoofer_mode:plan?.sub.mode??'off'})
}
