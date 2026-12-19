import { sections } from './dsp.mjs'
import { driverFor } from './drivers.mjs'
import { setOutputs } from './project.mjs'
import { remapCrossover } from './crossover.mjs'
import { activeCount, activeNames, defaultNames, outputOrder, bandOrder, mixerEnabled, resetMixer, supportsOutputs } from './routing.mjs'
import { $, esc, field, select, btn, options, tick, num, value, line } from './ui.mjs'

export function system({mod,mi,p,profile}) {
  const s=mod.system,flags=Object.keys(profile.mixerRequires)
  const option=key=>{
    const {label,choices}=profile.moduleOptions[key]
    return select(key,{...choices,'':'Unspecified'},s[key]??'',label)
  }
  return {
    title:'Module settings',glyph:'chip',
    body:`
      <div class="details">
        <div role="group" aria-label="Project profile" title="Defined by the project profile">
          ${line('Project profile',profile.name)}
          ${line('Sampling rate',profile.rate/1000+' kHz')}
          ${line('Processors',profile.controller+', '+profile.chip)}
        </div>
        <div id="device-summary"></div>
      </div>
      <div class="columns">
        ${field('module',mod.name,'Module name')}
        <label>Serial reference<input name="serial" maxlength="64" placeholder="From the label" value="${esc(s.serial)}"></label>
      </div>
      <h3>Output routing</h3>
      <div class="columns">
        ${select('native',profile.families,s.native,'Module family')}
        ${select('channels',{},s.channels,'Active outputs')}
      </div>
      <div id="third-role" hidden>
        ${select('thirdRole',{high:'Tweeter · CH1 → CH2 → CH3',sub:'Subwoofer line out · CH3 → CH1 → CH2'},mod.subwoofer?'sub':'high','CH3 role in project · acoustic order')}
      </div>
      <div class="columns">${profile.outputs.map((_,i)=>`<label>Out ${i+1}<input name="out${i}" maxlength="64" value="${esc(mod.outputs[i]??'')}"></label>`).join('')}</div>
      <p>Leave names blank for automatic labels. Output count applies to all presets. Manual settings stay on their numbered outputs.</p>
      <p class="warning" id="parked" hidden>Applying this layout clears splits and external sub targets that no longer fit, across all presets.</p>
      <div class="setup-flags">${flags.map(k=>tick(k,s[k],profile.mixerRequires[k])).join('')}</div>
      <p id="mixer-note"></p>
      <div class="columns">
        ${option('linkRole')}
        ${select('fanEnabled',{'':'Unspecified',on:'On',off:'Off'},s.fanEnabled===undefined?'':s.fanEnabled?'on':'off','Fan')}
      </div>
      <h3>DAC · ${profile.dac}</h3>
      ${option('dacFilter')}
      <div class="columns">${option('dacSound')}${option('dacNoise')}</div>
      <h3>Power</h3>
      <div class="columns">${num('startup',s.startup,'Start-up (dB)')}${num('standby',s.standby,'Standby (min)')}</div>
      ${tick('last',s.last,'Start at the last volume')}
      <div class="columns">
        ${select('standbyMode',{'':'Unspecified',...profile.standbyModes},s.standbyMode??'','Standby mode')}
        ${select('wakeOnLine',{'':'Unspecified',on:'On',off:'Off'},s.wakeOnLine===undefined?'':s.wakeOnLine?'on':'off','Wake on line')}
      </div>
      ${tick('detect',s.detect,'Signal detection')}
      <div class="columns">${option('detectOn')}${option('detectOff')}</div>
      <p>Lower thresholds detect quieter signals. Automatic detection runs on the master.</p>`,
    setup(form) {
      const t=form.elements
      const countOptions=count=>{
        const values={}
        for (const n of profile.outputs) if (supportsOutputs(profile,Number(t.native.value),n))
          values[n]=n===Number(t.native.value)?n+' · standard':n+' · extended'
        t.channels.innerHTML=options(values,count)
      }
      const update=e=>{
        if (e?.target===t.native) countOptions(t.native.value)
        const count=Number(t.channels.value),sub=t.thirdRole.value==='sub'
        $('#third-role').hidden=count!==3
        const defaults=defaultNames(count,sub)
        const channels=profile.layouts[t.native.value][count]
        for (let i=0;i<profile.outputs.length;i++) {
          const input=t['out'+i]
          input.parentNode.firstChild.textContent='Out '+(i+1)+(channels[i] && channels[i]!==i+1?' · CH'+channels[i]:'')
          input.closest('label').hidden=input.disabled=i>=count
          input.placeholder=defaults[i]??''
        }
        const old=outputOrder(mod),order=bandOrder(count,sub)
        $('#parked').hidden=!p.presets.some(pr=>{
          const xo=pr.banks[mi].xo
          if (!xo) return false
          const next=remapCrossover(xo,old,order)
          return !next || xo.sub.mode!==next.sub.mode || xo.edges.some(e=>e && !next.edges.includes(e))
        })
        t.startup.disabled=t.last.checked
        $('#mixer-note').textContent=!flags.every(k=>t[k].checked) && p.presets.some(pr=>pr.banks[mi].source==='User mixer')
          ?'User mixer routes will switch to L + R. Weights will be retained.'
          :'Choose User mixer in Input after enabling both options.'
      }
      countOptions(s.channels)
      for (const k of ['last','native','channels','thirdRole',...flags]) t[k].oninput=update
      update()
    },
    apply(next,data) {
      const m=next.modules[mi]
      setOutputs(next,mi,value(data,'native'),value(data,'channels'),data.get('thirdRole')==='sub')
      m.name=data.get('module').trim()
      m.outputs=m.outputs.map((out,i)=>data.get('out'+i)?.trim()??out)
      for (const k of flags) m.system[k]=data.has(k)
      Object.assign(m.system,{serial:data.get('serial').trim(),
        detect:data.has('detect'),last:data.has('last'),startup:data.has('last')?s.startup:value(data,'startup'),standby:value(data,'standby')})
      for (const k of ['standbyMode','fanEnabled','wakeOnLine',...Object.keys(profile.moduleOptions)]) {
        if (!data.get(k)) delete m.system[k]
        else m.system[k]=['fanEnabled','wakeOnLine'].includes(k)?data.get(k)==='on':value(data,k)
      }
      if (m.system.serial && m.system.serial!==s.serial && p.modules.some(other=>other.profile===m.profile && other.system.serial===m.system.serial))
        throw new Error('This serial already belongs to another module.')
      resetMixer(next,mi)
    },
  }
}

export function input({mod,bank,pi,mi,profile}) {
  const {mixWord}=driverFor(mod.profile).dsp
  const analog=input=>profile.analogInputs.includes(input)
  const mixer=mixerEnabled(profile,mod.system)
  const routes=profile.digitalRoutes.filter(route=>mixer || route!=='User mixer')
  const n=pi+1
  const flag=key=>tick(key+n,bank[key],profile.presetFlags[key])
  return {
    title:'Input & mixer',glyph:'sliders',
    body:`
      <div class="columns">${select('input'+n,Object.fromEntries(profile.inputs.map(v=>[v,v==='Digital'?'Auto':v])),bank.input,'Input · P'+n)}
      ${select('source',routes,bank.source,'Digital route · all presets')}</div>
      <h3>Preset ${n}</h3>
      <div class="columns">
        ${field('offset'+n,bank.volumeOffset??0,'Volume offset (dB)',`type="number" step="0.01" min="${profile.presetOffset[0]}" max="${profile.presetOffset[1]}"`)}
        ${flag('adcDigitalOut')}
      </div>
      <div class="setup-flags">${flag('lockVolume')}${flag('lockSource')}</div>
      <p>Locks apply to commands from the linked module. ADC routing applies to analog inputs.</p>
      <div id="mix">
        <h3>Output weights · preset ${pi+1}</h3>
        ${activeNames(mod).map((out,i)=>`<div class="mix-row"><strong>${esc(out)}</strong>
          ${num('l'+i,bank.mix[i][0],'Left')}${num('r'+i,bank.mix[i][1],'Right')}
          <small></small></div>`).join('')}
        <p>Signed weights from −1 to +1. The device uses a step of 1/${profile.mixScale}.</p>
      </div>
      <p id="input-note"></p>
      ${!mixer?btn('panel','chip','Configure mixer','secondary','data-page="system"'):''}
      <h3>Signal path</h3>
      <div class="details">
      ${line('Shared EQ',sections(bank.paths[0].filters)+' / '+profile.common)}
      ${activeNames(mod).map((out,i)=>line(esc(out),sections(bank.paths[i+1].filters)+' / '+profile.channel+' · '+bank.paths[i+1].delay+' ms')).join('')}
      ${line('Limiter',mod.system.softclip?'Linked':'Bypassed')}
      </div>`,
    setup(form) {
      const t=form.elements
      const update=()=>{
        $('#mix').hidden=t.source.value!=='User mixer'
        for (const [i,row] of form.querySelectorAll('.mix-row').entries()) {
          const vals=['l','r'].map(k=>t[k+i].valueAsNumber)
          row.querySelector('small').textContent=vals.every(v=>Number.isFinite(v) && Math.abs(v)<=1)
            ?'Device L / R · '+vals.map(mixWord).join(' / '):'Use −1 to +1'
        }
        $('#input-note').textContent=(analog(t['input'+n].value)?'Analog uses the mono path. ':'')+
          'Select a test signal below the graph to include routing.'
      }
      form.addEventListener('input',update)
      update()
    },
    apply(next,data) {
      const b=next.presets[pi].banks[mi]
      b.input=data.get('input'+n)
      b.volumeOffset=value(data,'offset'+n)
      for (const key of Object.keys(profile.presetFlags)) b[key]=data.has(key+n)
      if (data.get('source')!==bank.source)
        for (const preset of next.presets) preset.banks[mi].source=data.get('source')
      if (b.source==='User mixer')
        for (let i=0;i<activeCount(mod);i++) b.mix[i]=[value(data,'l'+i),value(data,'r'+i)]
    },
  }
}
