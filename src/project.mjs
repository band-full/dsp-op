import { types, hasGain, isLR4, slots, assignSlots, width, design, validateBiquad, sectionLimit } from './dsp.mjs'
import { defaultProfile, profileFor, driverFor } from './drivers.mjs'
import { activeCount, outputName, outputOrder, systemSettings, initialRouting, supportsOutputs, validateSystem, validateRouting } from './routing.mjs'
import { components, newCrossover, remapCrossover, hasSplit, validateCrossover } from './crossover.mjs'

export const uid = () => crypto.randomUUID()

export const newBiquad = (coefficients = [1,0,0,0,0]) =>
  ({ id: uid(), type: 'BQ', coefficients: coefficients.slice(), enabled: true })

export const newFilter = (type = 'PK', frequency = 1000, gain = 0, q = 1) =>
  type === 'BQ' ? newBiquad() : { id: uid(), type, frequency, gain, q, enabled: true }

export function newPath(common = false) {
  return { id: uid(), filters: [], ...(common ? {} : { trim: 0, delay: 0, inverted: false }) }
}

export function createProject({ name = 'Studio monitors', profile = defaultProfile, outputs = profile.defaultOutputs, count = 2, example = false } = {}) {
  const modules = Array.from({length: count}, (_, i) => ({
    id:uid(), name: count === 1 ? 'Speaker' : ['Left speaker','Right speaker'][i]??'Module '+(i+1),
    profile: profile.id, system:systemSettings(profile,outputs),
    outputs:Array(outputs).fill(''),
  }))
  const presets = Array.from({length:profile.presets}, (_, p) => {
    const name=p?'Preset '+(p+1):'Reference'
    const banks = modules.map((m,i) => {
      const paths = [newPath(true), ...m.outputs.map(() => newPath())]
      if (example && p === 0) {
        paths[1].filters = [
          newFilter('HP', 32, 0, Math.SQRT1_2),
          newFilter('PK', 78, 3.5, 1.1),
          newFilter('PK', 240, -4, 1.8),
          newFilter('PK', 720, 2, 1.25),
        ]
        if (outputs>1) paths.at(-1).filters=[newFilter('PK',4700,-2,1.5),newFilter('HS',10700,2.5,Math.SQRT1_2)]
      }
      return { ...initialRouting(profile,i,count), paths }
    })
    return { name, banks, links:[] }
  })
  const project={ format: 'dsp-op', version: 3, name, modules, presets, assets: [] }
  if (example && outputs>1) applyCrossover(project,0,modules.map((_,i)=>i),
    newCrossover(outputs===2?[2000]:[200,2200]))
  return project
}

export function readProject(source) {
  const project=validate(typeof source==='string'?JSON.parse(source):source)
  for (const {system} of project.modules) {
    delete system.mute
    delete system.master
  }
  return project
}

function conflict(bank,parts,profile) {
  for (const {fixed,channel} of parts) {
    if (!fixed) continue
    const layout=slots(bank.paths[channel].filters,profile.channel)
    for (let slot=fixed.slot;slot<fixed.slot+width(fixed);slot++) {
      if (layout[slot-1] && !layout[slot-1].xo) return {channel,slot}
    }
  }
}

// Reuse IDs for surviving edges when the number of active channels changes.
function reposition(bank,plan,profile,order) {
  const parts=plan?components(plan,profile,order):[]
  const removed=[]
  for (const [channel,path] of bank.paths.entries()) {
    if (!path.filters.some(f=>f.xo)) continue
    assignSlots(path.filters,profile.channel)
    path.filters=path.filters.filter(f=>{
      if (!f.xo) return true
      const part=parts.find(x=>x.channel===channel && x.xo===f.xo)
      if (!part?.fixed) { removed.push(f.id); return false }
      f.slot=part.fixed.slot
      return true
    }).sort((a,b)=>a.slot-b.slot)
  }
  if (hasSplit(plan)) bank.xo=plan
  else delete bank.xo
  return removed
}

// Only Config changes the channel count. Keep manual settings, measurements
// and links on their physical outputs, including currently disabled outputs.
export function setOutputs(p,mi,native,channels,subwoofer=p.modules[mi].subwoofer) {
  const profile=profileFor(p.modules[mi])
  check(supportsOutputs(profile,native,channels),
    'Choose a supported module and active output count.')
  const m=p.modules[mi]
  const previous=outputOrder(m)
  Object.assign(m.system,{native,channels})
  if (subwoofer) m.subwoofer=true
  else delete m.subwoofer
  const order=outputOrder(m)
  while (m.outputs.length<channels) {
    m.outputs.push('')
    for (const preset of p.presets) preset.banks[mi].paths.push(newPath())
  }
  if (previous.length===channels && order[0]===previous[0]) return
  for (const preset of p.presets) {
    const bank=preset.banks[mi]
    if (!bank.xo) continue
    const plan=remapCrossover(bank.xo,previous,order)
    unlink(preset,reposition(bank,plan,profile,order))
  }
}

export function applyCrossover(p,pi,indices,plan) {
  const preset=p.presets[pi]
  const targets=indices.map(mi=>{
    const m=p.modules[mi], order=outputOrder(m),count=order.length,profile=profileFor(m)
    check(count>1 && (!plan || plan.edges.length===count-1),
      `${m.name} has ${count} active output(s). Change outputs in Config first.`)
    const parts=plan?components(plan,profile,order):[]
    const busy=conflict(preset.banks[mi],parts,profile)
    if (busy) throw new Error(`${m.name} / ${outputName(m,busy.channel)} — section ${busy.slot} is occupied. Free it in EQ or leave this split manual.`)
    return {mi,parts,profile}
  })
  const groups=new Map()
  for (const {mi,parts,profile} of targets) {
    const bank=preset.banks[mi]
    for (const path of bank.paths) {
      if (!path.filters.some(f=>f.xo)) continue
      assignSlots(path.filters,profile.channel)
      unlink(preset,path.filters.filter(f=>f.xo).map(f=>f.id))
      path.filters=path.filters.filter(f=>!f.xo)
    }
    if (!hasSplit(plan)) { delete bank.xo; continue }
    bank.xo=structuredClone(plan)
    for (const {fixed,channel,xo} of parts) {
      if (!fixed) continue
      const path=bank.paths[channel]
      const f={id:uid(),...fixed}
      assignSlots(path.filters,profile.channel)
      path.filters.push(f)
      if (!groups.has(xo)) groups.set(xo,[])
      groups.get(xo).push(f.id)
    }
  }
  for (const ids of groups.values()) if (ids.length>1) preset.links.push({field:'frequency',ids})
}

export function items(preset) {
  return preset.banks.flatMap(({paths},m)=>paths.flatMap((path,c)=>{
    const rows=slots(path.filters)
    return [path,...path.filters].map(target=>({target,m,c,index:rows.indexOf(target)+1}))
  }))
}

export function fields(item) {
  if (!item.type) return 'trim' in item ? ['trim','delay','inverted'] : []
  if (item.type === 'BQ') return ['enabled']
  return ['frequency', ...(hasGain(item.type) ? ['gain'] : []), ...(isLR4(item.type) ? [] : ['q']), 'enabled']
}

export function group(preset, id, field) {
  return preset.links.find(l => l.field === field && l.ids.includes(id))?.ids ?? [id]
}

export function setValue(preset, id, field, value) {
  const ids = group(preset,id,field)
  const targets=items(preset).map(x=>x.target).filter(t=>ids.includes(t.id))
  check(targets.length && targets.every(t=>!t.xo && fields(t).includes(field)),
    'This parameter is fixed. Edit the split in Crossover.')
  for (const t of targets) t[field]=value
}

export function unlink(preset, ids, field) {
  for (const link of preset.links) {
    if (!field || link.field === field) link.ids = link.ids.filter(id => !ids.includes(id))
  }
  preset.links = preset.links.filter(l => l.ids.length > 1)
}

export function link(preset, field, ids) {
  check(!items(preset).some(x=>ids.includes(x.target.id) && x.target.xo),'Edit fixed sections in Crossover.')
  unlink(preset, ids, field)
  if (ids.length > 1) {
    preset.links.push({field, ids})
    const source = items(preset).find(({target}) => target.id === ids[0]).target
    setValue(preset, ids[0], field, source[field])
  }
}

export function changeType(preset, id, type, profile) {
  const {target:f,m,c}=items(preset).find(({target})=>target.id===id)
  check(!f.xo,'Edit fixed sections in Crossover.')
  assignSlots(preset.banks[m].paths[c].filters,sectionLimit(profile,c))
  if (type === 'BQ') {
    f.coefficients = design({...f,enabled:true},profile.rate)
    delete f.frequency
    delete f.gain
    delete f.q
  } else if (f.type === 'BQ') {
    delete f.coefficients
    Object.assign(f,{frequency:1000,gain:0,q:hasGain(type)?1:Math.SQRT1_2})
  }
  if (hasGain(type)) f.gain??=0
  if (type!=='BQ' && !isLR4(type)) f.q??=Math.SQRT1_2
  f.type = type
  for (const key of ['frequency','gain','q']) {
    if (!fields(f).includes(key)) unlink(preset, [id], key)
  }
}

export function check(value, msg) {
  if (!value) throw new Error(msg)
}

const validName = s => typeof s === 'string' && s.trim() && s.length <= 64
const between = (n, min, max) => Number.isFinite(n) && n >= min && n <= max
const list = (a, n) => Array.isArray(a) && a.length === n
const isId = x => typeof x === 'string' && /^[a-zA-Z0-9-]{1,64}$/.test(x)

export function validatePath(path, channel, count, profile) {
  check(!('type' in path) && isId(path.id) && Array.isArray(path.filters), 'Invalid signal path.')
  const common = channel===0, limit = sectionLimit(profile,channel)
  if (!common) {
    check(between(path.trim,...profile.trim), `Gain must be between ${profile.trim[0]} and +${profile.trim[1]} dB.`)
    const max = profile.delaySamples[Math.max(count,channel)]
    check(between(path.delay,0,1000*max/profile.rate),
      `Delay must be between 0 and ${max*1000/profile.rate} ms.`)
    check(typeof path.inverted === 'boolean', 'Invalid polarity.')
  } else {
    check(!('trim' in path || 'delay' in path || 'inverted' in path), 'Common EQ cannot contain output settings.')
    check(path.bypass===undefined || typeof path.bypass==='boolean','Invalid Common EQ state.')
  }
  for (const [i,f] of path.filters.entries()) {
    const n = `Filter ${f.slot??i+1}`
    check(isId(f.id) && typeof f.type === 'string' && Object.hasOwn(types, f.type)
      && (!common || profile.commonTypes.includes(f.type)), `${n} uses an unsupported type.`)
    check(typeof f.enabled === 'boolean', `${n} has an invalid bypass state.`)
    if (f.type === 'BQ') {
      try { validateBiquad(f.coefficients) }
      catch (e) { throw new Error(`${n} — ${e.message}`) }
      continue
    }
    check(Number.isFinite(f.frequency) && f.frequency>=profile.minFrequency && f.frequency<profile.rate/2,
      `${n} frequency must be at least ${profile.minFrequency} Hz and below Nyquist.`)
    if (hasGain(f.type)) check(Number.isFinite(f.gain), `${n} needs a finite gain.`)
    if (!isLR4(f.type)) check(Number.isFinite(f.q) && f.q>0, `${n} Q must be positive.`)
  }
  driverFor(profile.id).dsp.compile(path,limit)
}

export function validate(project, readFiles = true) {
  check(project?.format === 'dsp-op' && project.version === 3, 'Unsupported DSP Operator project format.')
  const {name,modules,presets,assets} = project
  check(validName(name), 'Enter a project name.')
  check(Array.isArray(modules) && modules.length >= 1, 'Keep at least one module in the project.')
  check(modules.every(m=>isId(m.id)) && new Set(modules.map(m=>m.id)).size===modules.length,
    'Each module needs a unique ID.')
  for (const m of modules) {
    const profile=profileFor(m)
    check(list(presets,profile.presets),`Expected ${profile.presets} presets.`)
    check(validName(m.name) && Array.isArray(m.outputs) && profile.outputs.includes(m.outputs.length)
      && m.outputs.every(out=>out==='' || validName(out)), 'Check module and output names.')
    validateSystem(m,profile)
    const overrides=m.outputs.filter(Boolean)
    check(new Set(overrides).size===overrides.length, 'Give each named output a distinct name.')
  }
  check(new Set(modules.map(m=>m.name)).size === modules.length, 'Give each module a distinct name.')
  for (const preset of presets) {
    check(validName(preset.name) && list(preset.banks,modules.length) && Array.isArray(preset.links), 'Invalid preset.')
    const refs = new Map()
    for (const [i,bank] of preset.banks.entries()) {
      const m = modules[i],profile=profileFor(m)
      check(list(bank.paths,m.outputs.length+1), 'Invalid input or output mapping.')
      validateRouting(m,bank,profile)
      validateCrossover(bank,outputOrder(m),profile)
      for (const [c,path] of bank.paths.entries()) {
        try { validatePath(path,c,activeCount(m),profile) }
        catch (e) { throw new Error(`${preset.name} / ${m.name} / ${outputName(m,c)} — ${e.message}`) }
        for (const target of [path,...path.filters]) {
          check(!refs.has(target.id), 'Duplicate path or filter ID.')
          refs.set(target.id,target)
        }
      }
    }
    const used = new Set()
    for (const {field,ids} of preset.links) {
      check(Array.isArray(ids) && ids.length > 1, 'Incomplete parameter link.')
      if (ids.some(id=>refs.get(id)?.xo))
        check(field==='frequency' && ids.every(id=>refs.get(id)?.xo), 'Invalid fixed crossover link.')
      for (const id of ids) {
        const x = refs.get(id)
        const key = id + '/' + field
        check(x && fields(x).includes(field) && !used.has(key) && x[field] === refs.get(ids[0])[field],
          'Invalid or conflicting parameter links.')
        used.add(key)
      }
    }
  }
  check(Array.isArray(assets), 'Missing asset list.')
  if (readFiles) for (const file of assets) validateAsset(file,project)
  return project
}

// File data is immutable. History shares large recordings across small parameter edits.
export function draft(project) {
  const { assets, ...config } = project
  return { ...structuredClone(config), assets: [...assets] }
}

export class Editor {
  constructor(project) {
    this.reset(project)
  }
  reset(project) {
    this.restore(validate(project))
  }
  // readProject validates the full project, including recordings.
  restore(project) {
    this.current = this.saved = project
    this.undoStack = []
    this.redoStack = []
  }
  commit(next,merge=false) {
    this.commitPreview(validate(next,false),merge)
  }
  commitPreview(next,merge=false) {
    if (!merge || this.current===this.saved || !this.undoStack.length) this.undoStack.push(this.current)
    if (this.undoStack.length > 100) this.undoStack.shift()
    this.current = next
    this.redoStack = []
  }
  edit(change) {
    const next = draft(this.current)
    change(next)
    this.commit(next)
  }
  undo() {
    if (!this.undoStack.length) return
    this.redoStack.push(this.current)
    this.current = this.undoStack.pop()
  }
  redo() {
    if (!this.redoStack.length) return
    this.undoStack.push(this.current)
    this.current = this.redoStack.pop()
  }
}

export function validateAsset(a, project) {
  check(validName(a.name) && Number.isInteger(a.m) && Number.isInteger(a.c)
    && a.c > 0 && a.c<=project.modules[a.m]?.outputs.length, 'Invalid measurement assignment.')
  if (a.kind === 'response') {
    check(Array.isArray(a.points) && a.points.length >= 2 && a.points.every((p,i) =>
      list(p,3) && Number.isFinite(p[0]) && p[0]>=0 && (!i || p[0] > a.points[i-1][0])
        && Number.isFinite(p[1]) && (p[2] === null || Number.isFinite(p[2]))),
    'Expected increasing frequencies, level in dB and optional phase in degrees.')
  } else {
    check(['fir','impulse'].includes(a.kind) && Number.isInteger(a.rate) && a.rate>0
      && Array.isArray(a.samples) && a.samples.length > 0 && a.samples.length <= 2097152
      && a.samples.every(Number.isFinite)
      && between(a.origin,0,a.samples.length-1) && Number.isInteger(a.origin),
    'Check the sample rate, time origin and samples (maximum 2,097,152).')
  }
  check(typeof a.timed === 'boolean' && validName(a.position) && Number.isFinite(a.offset),
    'Check the reference level and measurement position.')
  if (a.baseline) {
    check(list(a.baseline,2), 'Invalid measurement baseline.')
    const profile=profileFor(project.modules[a.m])
    a.baseline.forEach((path,i) => validatePath(path,i,profile.defaultOutputs,profile))
  }
  return a
}
