import { field, esc, modal, select } from './ui.mjs'
import { activeNames, activeCount, sameLayout } from './routing.mjs'
import { createProject, check } from './project.mjs'
import { addModule, matches, removeModule, copySettings } from './modules.mjs'
import { profileFor } from './drivers.mjs'
import { newFromDevice } from './sync.mjs'

const tick=(key,label,on=false)=>`<label class="choice"><input type="checkbox" name="${key}" ${on?'checked':''}>${label}</label>`

function unused(p,root) {
  let name=root
  for (let i=2;p.modules.some(m=>m.name===name);i++) name=root.slice(0,59)+' '+i
  return name
}

export function moduleDialog(action,editor,i,pi,selectModule) {
  const p=editor.current,m=p.modules[i],profile=profileFor(m)
  if (action==='copy-module') return copyDialog(p,i,pi,next=>{ editor.commitPreview(next); selectModule(i) })
  if (action==='remove-module') {
    const count=p.assets.filter(a=>a.m===i).length
    return modal('Remove '+m.name+'?',`<p>Disconnect this module and remove its preset banks, links and ${count} measurement(s) from the project. Undo restores the project data. The device stays unchanged.</p>`,()=>{
      editor.edit(next=>removeModule(next,i))
      selectModule(Math.min(i,editor.current.modules.length-1))
    },'Remove module')
  }
  const rename=action==='rename-module',clone=action==='clone-module'
  const title=rename?'Rename module':clone?'Duplicate module':'Add module'
  const name=rename?m.name:unused(p,clone?m.name.slice(0,59)+' copy':'Module '+(p.modules.length+1))
  modal(title,field('name',name,'Module name')+(rename?'':clone?
    '<p>Copy all presets, routing, module settings and internal links. The copy starts offline with no serial or measurements.</p>':
    select('outputs',profile.families,m.system.native,profile.name)),data=>{
      let target=i
      const value=data.get('name').trim()
      editor.edit(next=>{
        if (rename) next.modules[i].name=value
        else target=addModule(next,value,clone?{source:i}:{profile,outputs:+data.get('outputs')})
      })
      selectModule(target)
    },title)
}

function copyDialog(p,i,pi,commit) {
  const target=p.modules[i],{copyOptions}=profileFor(target)
  const sources=p.modules.flatMap((m,j)=>j===i?[]:[[j,m.name]])
  const form=modal('Copy settings to '+target.name,`
    <div class="columns">
      ${select('from',Object.fromEntries(sources),sources[0][0],'Copy from')}
      ${select('scope',{one:`P${pi+1} · ${p.presets[pi].name}`,all:'All presets'},'one','Presets')}
    </div>
    <div class="setup-flags">
      ${tick('common','Common EQ',true)}${tick('filters','Output EQ',true)}${tick('crossover','Crossover')}
      ${tick('levels','Gain, polarity & delay')}${tick('routing','Input, mixer & preset options')}
    </div>
    <h3>All presets</h3>
    <div class="setup-flags">${Object.entries(copyOptions).map(([k,label])=>tick(k,label)).join('')}</div>
    <h3>Output mapping</h3>
    <div class="columns mapping"></div>
    <div class="copy-preview" role="status"></div>
    <p>Changed sections, splits and levels lose their links. The serial, measurements and device stay unchanged.</p>`,data=>{
      const {changes,next}=plan(data)
      check(changes.length,'No changes to copy.')
      commit(next)
    },'Copy to project')
  const f=form.elements
  function plan(data) {
    return copySettings(p,+data.get('from'),i,{
      presets:data.get('scope')==='one'?[pi]:p.presets.map((_,j)=>j),
      mapping:activeNames(target).map((_,j)=>+data.get('map'+j)),
      ...Object.fromEntries(['filters','common','crossover','levels','routing',...Object.keys(copyOptions)].map(k=>[k,data.has(k)])),
    })
  }
  form.oninput=e=>{
    const source=p.modules[+f.from.value]
    if (!e || e.target===f.from) {
      const names=activeNames(source),dest=activeNames(target)
      form.querySelector('.mapping').innerHTML=dest.map((name,j)=>{
        const id=names.indexOf(name)
        return select('map'+j,{'0':'Skip',...Object.fromEntries(names.map((s,k)=>[k+1,s]))},
          id>=0?id+1:names.length===dest.length?j+1:0,esc(name)+' ←')
      }).join('')
    }
    const ordered=sameLayout(target,source) && activeNames(target).every((_,j)=>+f['map'+j].value===j+1)
    f.crossover.disabled=!ordered || activeCount(source)<2
    if (f.crossover.disabled) f.crossover.checked=false
    const status=form.querySelector('[role=status]'),alert=form.querySelector('[role=alert]')
    alert.textContent=''
    try {
      const {changes}=plan(new FormData(form))
      status.textContent=changes.join('\n')||'Selected settings already match.'
      form.querySelector('.primary').disabled=!changes.length
    } catch (error) {
      alert.textContent=error.message
      status.textContent=''
      form.querySelector('.primary').disabled=true
    }
  }
  form.oninput()
}

// Keep a newly chosen device outside the session map until a destination
// is confirmed, even when opening a different project closes existing links.
export function assignDevice(link,{editor,storage,mi,reset,attach,discard,online}) {
  const p=editor.current,{serial}=link.state,{model,outputs}=link.info,profile=profileFor(p.modules[mi])
  const existing=matches(p,serial,profile.id)
  if (existing.length===1 && !online(p.modules[existing[0]])) return attach(existing[0])
  const local=storage.find(serial,profile.id)
  const choices=[]
  for (const [i,m] of p.modules.entries()) {
    if (m.profile!==profile.id || online(m) || (existing.length?!existing.includes(i):m.system.serial)) continue
    choices.push(['slot'+i,'Assign to '+m.name])
  }
  if (!existing.length) choices.push(['add','Add a module to this project'])
  for (const [j,l] of local.entries()) choices.push(['open'+j,'Open '+l.name+' · '+l.module])
  choices.push(['new','Create a new project'])
  const title=model+' · '+(serial||'No serial')
  const role=choices.some(([key])=>key==='slot'+mi)?'slot'+mi:choices[0][0]
  const dirty=p!==editor.saved
  const form=modal('Connect '+link.protocol.name,`
    <div class="device-target">${esc(title)} · ${outputs} outputs</div>
    ${!serial?'<p class="warning">No serial available. This assignment lasts only for this session.</p>':
      existing.length?'<p class="warning">This serial is already in the project. Check the destination.</p>':''}
    ${local.map(l=>`<p>Also saved in <strong>${esc(l.name)}</strong> as ${esc(l.module)}.</p>`).join('')}
    ${select('role',Object.fromEntries(choices),role,'Destination')}
    ${field('name',unused(p,model),'Module name')}
    ${field('project',model,'Project name')}
    <p class="assignment-note"></p>
    ${dirty?tick('discard','Discard unsaved changes in this project'):''}`,data=>{
      check(link.state && p===editor.current,'The connection or project changed. Connect again.')
      const role=data.get('role'),name=data.get('name')?.trim()
      let index
      if (role.startsWith('slot')) {
        index=+role.slice(4)
        if (serial && !existing.length) editor.edit(next=>next.modules[index].system.serial=serial)
      } else if (role==='add') {
        editor.edit(next=>{
          index=addModule(next,name,{profile,outputs})
          newFromDevice(next,index,link.state)
        })
      } else {
        check(!dirty || data.has('discard'),'Confirm discarding unsaved changes.')
        if (role==='new') {
          const next=createProject({profile,name:data.get('project').trim(),outputs,count:1})
          index=0
          next.modules[0].name=name
          newFromDevice(next,0,link.state)
          reset(next)
          editor.saved=null
        } else index=storage.openMatch(local[+role.slice(4)],serial,profile.id)
      }
      attach(index)
    },'Connect',discard)
  const f=form.elements
  f.role.oninput=()=>{
    const r=f.role.value,add=r==='add'||r==='new',leaving=r==='new'||r.startsWith('open')
    f.name.disabled=f.name.parentNode.hidden=!add
    f.project.disabled=f.project.parentNode.hidden=r!=='new'
    if (dirty) f.discard.parentNode.hidden=!leaving
    form.querySelector('.assignment-note').textContent=(leaving?'The other modules will disconnect. ':'')+
      (add?'Import supported settings and presets from this board.':'Keep the project settings and compare them with this board.')
    form.querySelector('.primary').textContent=r==='new'?'Create & connect':leaving?'Open & connect':r==='add'?'Add & connect':'Connect'
  }
  f.role.oninput()
}
