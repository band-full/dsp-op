import { sections, assignSlots, insert, sectionLimit } from './dsp.mjs'
import { profileFor, driverFor } from './drivers.mjs'
import { validate, validateAsset, draft, unlink, check, newBiquad } from './project.mjs'
import { readFilters, writeFilters, parseBiquads, writeBiquads, readTextData, writeMeasurement, readWav, writeWav, hasPhase } from './exchange.mjs'
import { field, select, modal, download, esc } from './ui.mjs'
import { trackMeasurement } from './analytics.mjs'

const banks = {filters:'REW filters · TXT',biquads:'Biquad coefficients · TXT / CSV / SOS'}
const sosLabel='SOS (MATLAB / SciPy)'
const kinds = {
  ...banks, response:'REW measurement · TXT / FRD',
  impulse:'Measured impulse · WAV', fir:'FIR coefficients · TXT', wave:'Filter impulse · WAV',
}

function biquadHint(profile,path,slot) {
  if (!profile.gainInFirstSection) return ''
  return 'trim' in path ?
    slot>1?'Output gain and polarity are applied in section 1.':
    `Section 1 applies ${path.trim} dB · ${path.inverted?'inverted':'normal'} polarity to b0, b1 and b2. Enter coefficients before this gain.` :
    'Common EQ applies to all outputs before channel gain and polarity.'
}

export function biquadOptions(profile,path,slot) {
  const choices={
    standard:'Standard (SigmaStudio) · b0 b1 b2 a1 a2',
    feedback:'Inverted feedback (miniDSP) · b0 b1 b2 −a1 −a2',
  }
  if (slot) choices.sos=sosLabel+' · b0 b1 b2 a0 a1 a2'
  return select('format',choices,'standard',slot?'Coefficient format':'Format for five coefficients')+
    `<p>Six values automatically use ${sosLabel} · b0 b1 b2 a0 a1 a2.</p>
    <p>${profile.rate} Hz · No resampling. ${esc(biquadHint(profile,path,slot))}</p>`
}

export function exchangeDialog(action,ctx,done) {
  const {editor,mi,ci,path,title}=ctx
  const p=editor.current,profile=profileFor(p.modules[mi])
  if (action==='export') {
    const choices={}
    if (path.filters.length) {
      if (!path.filters.some(f=>f.type==='BQ')) choices.filters=`${kinds.filters} · ${path.filters.length} filters`
      choices.biquads='Biquad coefficients · '+sosLabel
    }
    p.assets.forEach((a,i)=>{
      if (a.m!==mi || a.c!==ci) return
      if (a.samples) choices['wav'+i]=a.name+' · WAV'
      if (a.kind==='fir') choices['txt'+i]=a.name+' · FIR TXT'
      if (a.kind==='response') choices['rew'+i]=a.name+' · REW TXT'
    })
    const form=modal('Export',`<p>${esc(title)}</p>`+
      (Object.keys(choices).length?select('key',choices,Object.keys(choices)[0],'File')+
       '<p id="details"></p>':'<p>Add a filter or import data for this path first.</p>'),data=>{
        const key=data.get('key')
        if (!key) return
        if (key==='filters') return download(title+' filters.txt',writeFilters(path.filters))
        if (key==='biquads') return download(title+' '+profile.rate+'Hz.sos',writeBiquads(path.filters,profile))
        const a=p.assets[+key.slice(3)]
        const name=a.name.replace(/\.[^.]*$/,'')
        if (key.startsWith('wav')) download(name+'.wav',writeWav(a.samples,a.rate),'audio/wav')
        if (key.startsWith('txt')) download(name+'.txt',a.samples.join('\n')+'\n')
        if (key.startsWith('rew')) download(name+'.txt',writeMeasurement(a.points))
      },Object.keys(choices).length?'Download':'Close')
    if (!form.elements.key) return
    const details=()=>{
      const k=form.elements.key.value
      const a=p.assets[+k.slice(3)]
      form.querySelector('#details').textContent=k==='filters' ?
        'Filter settings only. LR4 exports as two stages. Use the text report for interchange.' :
        k==='biquads'?`${profile.rate} Hz · b0 b1 b2 1 a1 a2. Unrounded, before output gain, polarity and delay. LR4 uses two rows. Gaps and bypassed sections export as unity.`:
        k.startsWith('wav')?`Mono float32 at ${a.rate} Hz. No normalisation. Time zero is sample ${a.origin} and must be specified on reimport.`:
        k.startsWith('txt')?`${a.samples.length} taps, one per line. Set ${a.rate} Hz on reimport.`:
        'Frequency in Hz, original level in dB and phase in degrees where available.'
    }
    form.elements.key.onchange=details
    details()
    return
  }

  let pending, revision=0
  const form=modal('Import',`<p>Destination · <strong>${esc(title)}</strong></p>
    ${select('kind',ctx.measure?{response:kinds.response,impulse:kinds.impulse}:ci?kinds:banks,ctx.measure?'response':'filters','Data type')}
    <label>Local file<input type="file" name="file" required></label>
    <div id="options"></div><div class="preview" hidden></div>`,async data=>{
    if (pending) {
      editor.commitPreview(pending.next)
      trackMeasurement(pending.asset?.kind,data.get('file').name)
      done(pending.asset)
      return
    }
    const currentRevision=++revision
    const result=await previewImport(p,ctx,data)
    if (revision !== currentRevision) return false
    pending=result
    form.querySelector('.preview').textContent=result.message
    form.querySelector('.preview').hidden=false
    form.querySelector('.primary').textContent='Import'
    return false
  },'Preview')
  const clear=()=>{
    revision++
    pending=null
    form.querySelector('.preview').hidden=true
    form.querySelector('[role=alert]').textContent=''
    form.querySelector('.primary').textContent='Preview'
  }
  const options=()=>{
    const k=form.elements.kind.value
    form.elements.file.accept=['impulse','wave'].includes(k)?'.wav':k==='biquads'?'.txt,.csv,.sos':'.txt,.frd,.csv'
    form.querySelector('#options').innerHTML=Object.hasOwn(banks,k)?
      (k==='biquads'?biquadOptions(profile,path):'')+
      select('mode',{append:'Append to this path',replace:'Replace unlocked filters'},'append','Filter bank'):
      (k==='fir'?field('rate',profile.rate,'Coefficient rate (Hz)','type="number" min="1"'):
        k==='response'?'':field('channel',1,'WAV channel (1-based)','type="number" min="1"'))+
      (['impulse','response'].includes(k)?`
        ${k==='impulse'?field('origin',0,'Time zero (sample index)','type="number" min="0"'):''}
        <div class="columns">${field('position','On axis','Position')}
        ${field('offset',0,'Plot offset (dB)','type="number" step="any"')}</div>
        <label class="choice"><input name="timed" type="checkbox">Shares a timing reference with the other drivers</label>
        <label class="choice"><input name="baseline" type="checkbox">Measured through the current signal path</label>`:'')
    clear()
  }
  form.oninput=clear
  form.elements.kind.onchange=options
  options()
}

export async function previewImport(p,{pi,mi,ci},data) {
  const profile=profileFor(p.modules[mi])
  const kind=data.get('kind'), file=data.get('file')
  check(file?.size, 'Select a non-empty local file.')
  const next=draft(p)
  const preset=next.presets[pi], {paths}=preset.banks[mi]
  const destination=paths[ci]
  let message,a
  if (Object.hasOwn(banks,kind)) {
    const text=await file.text()
    const input=kind==='biquads'?parseBiquads(text,data.get('format')??'standard'):null
    const filters=input?input.rows.map(newBiquad):readFilters(text,profile.rate)
    const replace=data.get('mode')==='replace'
    if (replace) {
      assignSlots(destination.filters,sectionLimit(profile,ci))
      unlink(preset,destination.filters.filter(f=>!f.xo).map(f=>f.id))
      destination.filters=destination.filters.filter(f=>f.xo)
      // Full SOS exports include the fixed tail. Keep the locks if the device words match.
      if (kind==='biquads' && destination.filters.length && filters.length===profile.channel) {
        const {designBank,sectionWords}=driverFor(profile.id).dsp
        const fixed=designBank({filters:destination.filters}).rows
        const incoming=designBank({filters}).rows
        const start=profile.channel-sections(destination.filters)
        for (let i=start;i<profile.channel;i++) {
          const expected=sectionWords(fixed[i]).words,actual=sectionWords(incoming[i]).words
          check(expected.every((word,k)=>word===actual[k]),`Section ${i+1} differs from the fixed crossover.`)
        }
        filters.length=start
      }
    }
    for (const f of filters) insert(destination,f,sectionLimit(profile,ci))
    validate(next,false)
    message=`${replace?'Keep fixed crossovers, replace editable filters and their links with':'Append'} ${filters.length} filters. ${sections(destination.filters)} / ${sectionLimit(profile,ci)} sections will be occupied.`
    if (input?.sosCount) message+=` Detected ${sosLabel} · ${input.sosCount} of ${input.rows.length} rows.`
    if (input) message+=' Destination sections · '+filters.map(f=>f.slot).join(', ')+'.'
  } else {
    const filter=kind==='fir' || kind==='wave'
    a={kind:filter?'fir':kind,m:mi,c:ci,name:file.name.slice(0,64),
      position:filter?'Filter':data.get('position').trim(),offset:Number(data.get('offset')),
      timed:!filter&&data.has('timed'), baseline:data.has('baseline')?[paths[0],paths[ci]]:null}
    if (kind==='response') {
      a.points=readTextData(await file.text())
      message=`${a.points.length} points · ${a.points[0][0]}–${a.points.at(-1)[0]} Hz.`
    } else {
      a.origin=Number(data.get('origin'))
      if (kind==='fir') {
        a.samples=readTextData(await file.text(),true)
        a.rate=Number(data.get('rate'))
      } else {
        const wav=readWav(await file.arrayBuffer())
        a.samples=wav.read(Number(data.get('channel'))-1)
        a.rate=wav.rate
      }
      message=`${a.samples.length} ${filter?'taps':'samples'} · ${a.rate} Hz. No normalisation or resampling.`
    }
    validateAsset(a,next)
    if (filter && !profile.fir) message+=' Preview and export only. '+profile.name+' has no FIR slot.'
    else if (!hasPhase(a)) message+=' Phase is missing or all zero. Magnitude only.'
    else if (!a.timed) message+=' No shared timing. Acoustic sum unavailable.'
    next.assets.push(a)
  }
  return {next,asset:a,message}
}
