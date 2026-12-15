const paths = {
  usb: 'M12 21V4m-3 3 3-4 3 4m-3 11-6-5v-2m6 4 6-5V8M4.5 9.5a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0M16.5 5h3v3h-3zM10 21a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  split: 'M2 5h4c7 0 5 14 12 14h4M2 19h4c7 0 5-14 12-14h4',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
  level: 'M3 19V9m6 10V3m6 16v-6m6 6V7',
  unity:'M1 12h22',
  disk:'M4 3h12l5 5v13H3V3zm3 0v6h9V3M7 21v-8h10v8',
  reset:'M4 11a8 8 0 1 1 2 6M4 5v6h6',
  output:'M4 4h16v16H4zM7 12h10M13 8l4 4-4 4',
  logo: 'M2 10v4M6 6v12M10 2v20M14 8v8M18 5v14M22 10v4',
  undo: 'M9 5 4 10l5 5M4 10h10a6 6 0 0 1 6 6v2',
  redo: 'm15 5 5 5-5 5M20 10H10a6 6 0 0 0-6 6v2',
  open: 'M3 19V5a1 1 0 0 1 1-1h5l2 3h7a1 1 0 0 1 1 1v2M3 19l3-9h16l-3 9z',
  save: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  import: 'M12 15V3m-5 5 5-5 5 5M4 15v5h16v-5',
  swap: 'M7 20V4m-4 4 4-4 4 4m6-4v16m4-4-4 4-4-4',
  down: 'm6 9 6 6 6-6',
  plus: 'M5 12h14M12 5v14',
  minus: 'M5 12h14',
  close: 'M6 6l12 12M6 18 18 6',
  edit: 'M4 16 16.5 3.5a1.4 1.4 0 0 1 2 0l2 2a1.4 1.4 0 0 1 0 2L8 20l-5 1zM14 6l4 4',
  copy: 'M9 9h12v12H9zM15 5V3H3v12h2',
  link: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7L12 5M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7L12 19',
  trash: 'M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15M10 10v7m4-7v7',
  expand: 'M4 9V4h5m6 0h5v5m0 6v5h-5M9 20H4v-5',
  shrink: 'M9 4v5H4m11-5v5h5m0 6h-5v5m-6 0v-5H4',
  sliders: 'M3 6h4m4 0h10M3 12h10m4 0h4M3 18h5m4 0h9M7 4v4h4V4zM13 10v4h4v-4zM8 16v4h4v-4z',
  eq: 'M3 9v6m4.5-9v12M12 4v16m4.5-12v8M21 10v4',
  speaker: 'M6 2h12q1.5 0 1.5 1.5v17Q19.5 22 18 22H6q-1.5 0-1.5-1.5v-17Q4.5 2 6 2M8 14.5a4 4 0 1 0 8 0 4 4 0 1 0-8 0M11 6.5a1 1 0 1 0 2 0 1 1 0 1 0-2 0',
  chip: 'M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
  time: 'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M12 7v5l3 2',
  gain: 'M4 18v-4m5 4v-7m5 7V8m5 10V4',
  polarity: 'M4 12a8 8 0 1 0 16 0 8 8 0 1 0-16 0M4 20 20 4',
  compare: 'M12 3v18M9 6H4v12h5m6-12h5v12h-5',
  unplug: 'm3 3 18 18M14 8l5-5m-1 9 4-4M7 9 4 12a4 4 0 0 0 0 6l2 2a4 4 0 0 0 6 0l3-3M3 21l2-2',
  menu: 'M3 6h18M3 12h18M3 18h18',
  file: 'M5 3h9l5 5v13H5zM14 3v6h5M8 14h8m-8 3h5',
  check: 'M4 12l5 5L20 6',
  PK: 'M1 17C9 17 7 5 12 5s3 12 11 12',
  LS: 'M1 6h6c6 0 4 12 10 12h6',
  HS: 'M1 18h6c6 0 4-12 10-12h6',
  HP: 'M2 20C7 8 8 6 14 6h8',
  LP: 'M2 6h8c6 0 7 2 12 14',
  NO: 'M1 6c8 0 7 13 11 13S15 6 23 6',
  AP: 'M1 12h22',
  BQ: 'M6 4H3v16h3M18 4h3v16h-3M8 9h8M8 15h8',
}

export const $ = sel => document.querySelector(sel)
export const esc = val => String(val).replace(/[&<>"']/g, ch =>
  ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[ch])

export function icon(name,size=17) {
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name.replace('4','')]}"/></svg>`
}

export const btn = (act, glyph, label, cls='', extra='') =>
  `<button type="button" class="${cls}" data-act="${act}" ${extra}>${glyph?icon(glyph):''}${label}</button>`

export const tool = (act, glyph, title, extra='',cls='') =>
  btn(act,glyph,'','tool '+cls,`title="${esc(title)}" aria-label="${esc(title)}" ${extra}`)

export function options(values, selected) {
  const entries = Array.isArray(values) ? values.map(v=>[v,v]) : Object.entries(values)
  return entries.map(([value,label]) =>
    `<option value="${esc(value)}" ${String(value)===String(selected)?'selected':''}>${esc(label)}</option>`).join('')
}
export const select = (name, choices, value, label) =>
  `<label>${label}<select name="${name}">${options(choices,value)}</select></label>`
export const field = (name,value,label,attrs='') =>
  `<label>${label}<input required name="${name}" maxlength="64" value="${esc(value)}" ${attrs}></label>`

export const tick=(name,on,label)=>`<label class="choice"><input type="checkbox" name="${name}" ${on?'checked':''}>${label}</label>`
export const num=(name,value,label,attrs='')=>field(name,value,label,'type="number" step="any" '+attrs)
export const value=(data,key)=>data.get(key)?.trim()?Number(data.get(key)):NaN
export const line=(label,text)=>`<div class="detail"><span>${label}</span><strong>${text}</strong></div>`

let clearNotice
export function notify(message, error=false, duration=error?6500:2600) {
  const box=$('#toast')
  box.className=error?'error':''
  box.textContent=message
  box.hidden=false
  clearTimeout(clearNotice)
  clearNotice=setTimeout(()=>box.hidden=true,duration)
}

export function modal(title, body, submit, accept='Apply',cancel=()=>{}) {
  const dialog=$('#dialog')
  dialog.innerHTML=`<form>
    <div class="heading"><h2 id="modal-title">${esc(title)}</h2>${tool('cancel','close','Close')}</div>
    <div class="body">${body}</div>
    <p role="alert"></p>
    <div class="actions">${btn('cancel','','Cancel','secondary')}<button class="primary">${accept}</button></div>
  </form>`
  const form=dialog.querySelector('form')
  form.onsubmit=async e=>{
    e.preventDefault()
    const alert=form.querySelector('[role=alert]')
    try {
      if (await submit(new FormData(form),form)!==false && dialog.contains(form)) dialog.close()
    } catch (e) { alert.textContent=e.message }
  }
  dialog.oncancel=cancel
  dialog.querySelectorAll('[data-act=cancel]').forEach(b=>b.onclick=()=>{ cancel(); dialog.close() })
  if (!dialog.open) dialog.showModal()
  return form
}

export function download(name, data, type='text/plain') {
  const a=document.createElement('a')
  a.href=URL.createObjectURL(new Blob([data],{type}))
  a.download=name.replace(/[\\/:*?"<>|]/g,'-')
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),30000)
}
