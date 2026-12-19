import { readProject } from './project.mjs'
import { matches } from './modules.mjs'
import { track } from './analytics.mjs'
import { modal, esc, btn, tool, download, notify, $ } from './ui.mjs'

const prefix='dsp-op:project:'
const tabKey='dsp-op:reload'
export function browserProjects(storage) {
  const names=[]
  for (let i=0;i<storage.length;i++) {
    const key=storage.key(i)
    if (key.startsWith(prefix)) names.push(key.slice(prefix.length))
  }
  return names.sort((a,b)=>a.localeCompare(b))
}

export function storeProject(storage,name,p,replace=false) {
  const key=prefix+name
  if (!name.trim()) throw new Error('Choose a name for the browser copy.')
  if (!replace && storage.getItem(key)!==null) throw new Error('That name is in use. Confirm replacement or enter a new name.')
  try { storage.setItem(key,JSON.stringify(p)) }
  catch { throw new Error('Browser storage is full or unavailable. Save to a file instead.') }
}

export function projectMatches(storage,serial,profileId,exclude) {
  if (!serial) return []
  return browserProjects(storage).flatMap(name=>{
    if (name===exclude) return []
    try {
      const p=readProject(storage.getItem(prefix+name))
      return matches(p,serial,profileId).map(i=>({name,i,module:p.modules[i].name}))
    } catch { return [] }
  })
}

export async function writeProject(file,p) {
  const writer=await file.createWritable()
  try { await writer.write(JSON.stringify(p)) }
  catch(e) { await writer.abort(); throw e }
  await writer.close()
}

// Keep a reference to a named copy. A file handle cannot go into sessionStorage,
// so keep only the last saved file contents and ask for a destination on Save.
export function rememberTab(tab,target,saved,view) {
  tab.removeItem(tabKey)
  if (!target || !saved) return tab.setItem(tabKey,'{}')
  const source=target.name?{name:target.name}:{file:target.file?.name??target.source,project:saved}
  try { tab.setItem(tabKey,JSON.stringify({...source,view})) }
  catch { tab.setItem(tabKey,JSON.stringify({file:source.file,failed:true})) }
}

export function restoredTab(tab,storage) {
  const raw=tab.getItem(tabKey)
  tab.removeItem(tabKey)
  const data=JSON.parse(raw??'{}')
  if (data.failed) throw new Error('Reopen '+(data.file||'the project')+' with Open. Tab storage is full.')
  if (!raw) {
    const names=browserProjects(storage)
    if (names.length>1) return {choose:true}
    data.name=names[0]
  }
  if (!data.name && !data.project) return null
  const view=data.view??{}
  if (!data.name) return {project:readProject(data.project),target:{source:data.file},view}
  const text=storage.getItem(prefix+data.name)
  if (!text) throw new Error('The saved browser copy is missing. Choose a project with Open.')
  return {project:readProject(text),target:{name:data.name},view}
}

const picker={types:[{description:'DSP Operator project',accept:{'application/json':['.dspop','.json']}}]}
const fileName=p=>p.name.replace(/[\\/:*?"<>|]/g,'-')+'.dspop'

export function projectStorage(editor,showProject,refresh) {
  let target=null
  const mark=(p,destination)=>{
    target=destination
    editor.saved=p
    track('project_save',{project_storage:target.name?'browser':'file'})
    refresh()
    notify('Saved · '+(target.file?.name??target.name))
  }
  async function save(as=false) {
    const p=editor.current
    if ((target?.file || target?.name) && !as) {
      const current=target
      try {
        if (current.file) await writeProject(current.file,p)
        else storeProject(localStorage,current.name,p,true)
        if (current===target) mark(p,current)
      } catch(e) { notify(e.message+' Use Save as to choose another destination.',true) }
      return
    }
    const supportsFile=!!window.showSaveFilePicker
    const form=modal('Save project',`
      <div class="destinations">
        ${btn('disk','file','Choose file…','secondary',supportsFile?'':'disabled')}
        ${btn('download','save','Download a copy','secondary')}
      </div>
      ${supportsFile?'':'<p>This browser cannot choose a writable file. Use a download or save in this browser.</p>'}
      <h3>Local storage</h3>
      <label>Project in this browser<input name="local" required maxlength="64" value="${esc(target?.name??p.name)}"></label>
      <label class="choice" hidden><input type="checkbox" name="replace">Replace the existing browser copy</label>
      <p>Stored only on this site in this browser. Clearing site data removes these projects.</p>`,data=>{
      const name=data.get('local').trim()
      storeProject(localStorage,name,p,data.has('replace'))
      mark(p,{name})
    },'Save in browser')
    const {local,replace}=form.elements
    local.oninput=()=>{
      replace.checked=false
      try { replace.parentNode.hidden=localStorage.getItem(prefix+local.value.trim())===null }
      catch { form.querySelector('.primary').disabled=true; form.querySelector('[role=alert]').textContent='Browser storage is unavailable.' }
    }
    local.oninput()
    form.querySelector('[data-act=download]').onclick=()=>{
      download(fileName(p),JSON.stringify(p),'application/json')
      track('project_download')
      $('#dialog').close()
      notify('Copy requested. The current save location is unchanged.')
    }
    form.querySelector('[data-act=disk]').onclick=async()=>{
      try {
        const file=await window.showSaveFilePicker({...picker,suggestedName:fileName(p)})
        await writeProject(file,p)
        mark(p,{file})
        $('#dialog').close()
      } catch(e) { if(e.name!=='AbortError') form.querySelector('[role=alert]').textContent=e.message }
    }
  }

  function openProject(project,destination) {
    editor.restore(project)
    target=destination
    track('project_open',{project_storage:target.name?'browser':'file'})
    showProject()
  }
  function load(text,destination) {
    const p=readProject(text)
    const apply=()=>{ $('#dialog').close(); openProject(p,destination) }
    if (editor.current===editor.saved) apply()
    else modal('Open project',`<p>Open ${esc(p.name)} and discard unsaved changes?</p>`,apply,'Open project')
  }
  $('#project-file').onchange=async e=>{
    const file=e.target.files[0]
    e.target.value=''
    if (!file) return
    try { load(await file.text(),{source:file.name}) }
    catch(e) { notify('Cannot open project. '+e.message,true) }
  }
  function open() {
    let names=[],error=false
    try { names=browserProjects(localStorage) } catch { error=true }
    const form=modal('Open project',`
      <h3>Local storage</h3>
      ${names.map((name,i)=>`<div class="local-item">
        ${btn('load','file','<span>'+esc(name)+'</span>','plain',`data-i="${i}"`)}
        ${tool('forget','trash','Delete browser copy of '+name,`data-i="${i}"`,'danger')}</div>`).join('')
        || `<p>${error?'Browser storage unavailable.':'No projects saved here yet.'}</p>`}`,async ()=>{
        if (!window.showOpenFilePicker) { $('#project-file').click(); return }
        try {
          const [file]=await window.showOpenFilePicker(picker)
          load(await (await file.getFile()).text(),{file})
        } catch(e) {
          if (e.name!=='AbortError') throw e
        }
        return false
      },'Choose file…')
    form.querySelectorAll('.local-item button').forEach(b=>b.onclick=()=>{
      const name=names[+b.dataset.i]
      if (b.dataset.act==='load') {
        try { load(localStorage.getItem(prefix+name),{name}) }
        catch(e) { form.querySelector('[role=alert]').textContent=e.message }
      } else {
        modal('Delete browser copy',`<p>Remove ${esc(name)} from this browser?</p>`,()=>{
          localStorage.removeItem(prefix+name)
          if (target?.name===name) { target=null; editor.saved=null; refresh() }
          open()
        },'Delete')
      }
    })
  }
  function find(serial,profileId) {
    try { return projectMatches(localStorage,serial,profileId,target?.name) }
    catch { return [] }
  }
  function openMatch({name,i,module},serial,profileId) {
    const p=readProject(localStorage.getItem(prefix+name))
    if (!matches(p,serial,profileId).includes(i) || p.modules[i].name!==module)
      throw new Error('The saved project changed. Connect again to review it.')
    openProject(p,{name})
    return i
  }
  function remember(view) {
    try { rememberTab(sessionStorage,target,editor.saved,view) }
    catch { /* Site data may be blocked. Explicit project files remain usable. */ }
  }
  function restore() {
    try {
      const state=restoredTab(sessionStorage,localStorage)
      if (state?.choose) { open(); return }
      if (!state) return
      editor.restore(state.project)
      target=state.target
      if (target.source) notify('Restored '+target.source+' from this tab. Choose a file on the next save.')
      return state.view
    } catch (e) { notify('Could not restore the last project. '+e.message,true) }
  }
  return {save,open,find,openMatch,remember,restore,clear:()=>{target=null},label:()=>target?.file?.name??target?.name}
}
