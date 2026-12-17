import { driverFor } from './drivers.mjs'
import { activeNames, channelNumbers } from './routing.mjs'
import { esc, select } from './ui.mjs'

const rounded=(v,digits)=>v==null?'':Number(v.toFixed(digits))
const times={attackMs:'attack',releaseMs:'release'}
const parameter=key=>times[key]??(key==='power' || key==='volts'?'threshold':key)

export function limiter({mod,mi}) {
  const {profile:{limiter:profile},dsp}=driverFor(mod.profile)
  const rows={
    ohms:['Load · Ω',...profile.load,1/profile.loadScale],power:['Threshold · W',0],volts:['V RMS',0],
    attackMs:['Attack · ms',...profile.attackRange],releaseMs:['Release · ms',...profile.releaseRange],
  }
  const raw={threshold:['Threshold',0,profile.maxThreshold],attack:['Attack',0,profile.maxCoefficient],
    release:['Release',0,profile.maxCoefficient]}
  const {amp,bridged,limiters,softclip}=mod.system
  let model=structuredClone({amp,bridged,limiters})
  const channels=channelNumbers(mod),names=activeNames(mod)
  const columns=fn=>channels.map((ch,i)=>`<td>${fn(ch,i)}</td>`).join('')
  const table=(fields,extra='')=>`<table class="limiter-grid">
    <thead><tr><th>Output</th>${channels.map((ch,i)=>`<th title="${esc(names[i])}">CH${ch}<small>${esc(names[i])}</small></th>`).join('')}</tr></thead>
    <tbody>${Object.entries(fields).map(([key,[label,min,max,step]])=>`
      <tr><th>${label}</th>${columns(ch=>`<input type="number" name="${key}${ch}" data-key="${key}" data-ch="${ch}"
        aria-label="CH${ch} ${label}" placeholder="—" min="${min}" ${max==null?'':'max="'+max+'"'} step="${step??'any'}">`)}</tr>`).join('')}
      ${extra}</tbody></table>`
  const ratings=`<tr id="ratings"><th>Max power · W</th>${columns(ch=>`<button type="button" class="secondary" data-rating="${ch}"></button>`)}</tr>`
  return {
    title:'Linked limiter',glyph:'level',
    body:`
      <div class="actions limiter-actions">
        <label class="choice"><input type="checkbox" name="softclip" ${softclip?'checked':''}>Softclip</label>
        ${channels.length>1?'<label class="choice" title="Edit the attack or release time for all visible channels"><input type="checkbox" name="linkTimes">Link times</label>':''}
        <span class="spacer"></span><button type="button" id="load-limiter" class="secondary" hidden>Load device limiter</button>
      </div>
      <div class="columns limiter-model">
        ${select('amp',{...profile.amps,0:'Select amplifier…'},amp,'Amplifier')}
        <label class="choice"><input type="checkbox" name="bridged" ${bridged?'checked':''}>Bridge (BTL)</label>
      </div>
      ${table(rows,ratings)}
      <small id="limiter-note" role="status"></small>
      <details class="advanced">
        <summary>DSP coefficients</summary>
        ${table(raw)}
        <p>Threshold 0–${profile.maxThreshold}. Attack and release 0–${profile.maxCoefficient}. Only coefficients from ${profile.minTimeCoefficient} to ${profile.maxTimeCoefficient} convert to milliseconds.</p>
      </details>
      <p>All presets share these settings. The lowest gain applies to every channel. Power and voltage are estimates.
        Amplifier and bridge changes require an explicit choice in Compare &amp; sync.</p>`,
    setup(form) {
      const t=form.elements
      const load=form.querySelector('#load-limiter')
      const ratings=form.querySelector('#ratings')
      const note=form.querySelector('#limiter-note')
      const show=editing=>{
        const key=editing?.dataset.key
        const linked=times[key] && t.linkTimes?.checked
        let mismatch=false,outside=false,message=''
        ratings.hidden=!channels.some(ch=>model.limiters[ch-1].watts!=null)
        for (const ch of channels) {
          const l=model.limiters[ch-1],v=dsp.limiter.values(model,ch)
          const values={ohms:v.ohms,power:rounded(v.power,2),volts:rounded(v.volts,3),
            attackMs:rounded(v.attack,3),releaseMs:rounded(v.release,3)}
          const current=ch===Number(editing?.dataset.ch)
          if (current && times[key] && values[key]!==rounded(editing.valueAsNumber,3))
            message='Limited to '+values[key]+' ms'
          if (linked) values[key]=editing.value
          for (const k in raw) values[k]=l[k]
          for (const [k,value] of Object.entries(values)) {
            const field=t[k+ch]
            if (k in raw) field.title=String(l[k])
            if (field===editing) continue
            field.disabled=(k==='volts' || k==='power') && !v.scale || k==='ohms' && model.bridged && ch===2
            // Keep invalid input visible until that parameter is fixed or reset.
            const replaced=(current || linked) && parameter(k)===parameter(key)
            if (editing && !field.disabled && !field.validity.valid && !replaced) continue
            field.setCustomValidity('')
            field.value=value??''
            field.required=value!=null && value!==''
          }
          const use=ratings.querySelector('[data-rating="'+ch+'"]')
          use.disabled=!v.mismatch
          use.textContent=v.watts??'—'
          use.title=v.mismatch?'Set CH'+ch+' threshold from this rating':'Driver rating'
          use.setAttribute('aria-label','CH'+ch+' driver rating · '+(v.watts??'—')+' W')
          mismatch||=v.mismatch
          outside||=v.attack==null || v.release==null
        }
        note.textContent=message || (!model.amp?'Choose the amplifier to convert CH1 and CH2 thresholds.':
          mismatch?'Select a highlighted rating to set the threshold to that power.':
          outside?'Use DSP coefficients to edit times shown as a dash.':'')
        note.hidden=!note.textContent
      }
      form.addEventListener('input',({target:f})=>{
        const key=f.dataset.key,ch=+f.dataset.ch
        if (f===t.amp) model.amp=+f.value
        else if (f===t.bridged) model.bridged=f.checked
        else if (key) {
          f.setCustomValidity('')
          f.required=true
          if (!f.validity.valid) return
          try {
            const linked=times[key] && t.linkTimes?.checked
            for (const c of linked?channels:[ch]) dsp.editLimiter(model,c,key,f.valueAsNumber)
          } catch (e) {
            f.setCustomValidity(e.message)
            note.textContent=e.message
            note.hidden=false
            return
          }
        } else return
        show(f)
      })
      for (const button of ratings.querySelectorAll('button')) button.onclick=()=>{
        const ch=+button.dataset.rating,field=t['power'+ch]
        field.value=model.limiters[ch-1].watts
        field.dispatchEvent(new Event('input',{bubbles:true}))
      }
      load.addEventListener('snapshot',e=>{
        model=structuredClone(e.detail)
        t.amp.value=model.amp
        t.bridged.checked=model.bridged
        show()
        form.dispatchEvent(new Event('input'))
      })
      show()
    },
    apply(next,data) {
      Object.assign(next.modules[mi].system,structuredClone(model),{softclip:data.has('softclip')})
    },
  }
}
