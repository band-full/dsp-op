import { stepResponse } from './dsp.mjs'
import { estimateImpulse, peakTime } from './exchange.mjs'
import { esc } from './ui.mjs'

export const windows=[.1,.2,.5,1,2,5,10,20,50,100,200,500,1000]
const limit=windows.at(-1)
const clamp=(x,lo,hi)=>Math.max(lo,Math.min(x,hi))
const names={impulse:'Impulse',step:'Step'}
const format=x=>Number(x.toPrecision(4)).toString().replace('-','−')

const gestureGap=180 // ms of silence when the browser supplies no momentum phase
const sampleWindow=50 // ms from the first ambiguous event, including a lone wheel notch

function looksLikeWheel(samples) {
  // Without wheel units, look for a repeated step of at least one line.
  if (samples.length>1 && samples.every(s=>!s.ticks)) {
    const step=Math.min(...samples.map(s=>s.pixels))
    return step>=16 && samples.every(s=>s.pixels%step===0)
  }
  return samples.every(({pixels,ticks})=>ticks
    ? ticks%120===0 || Math.abs(ticks-3*pixels)>1
    : pixels>=50)
}

function ticks(lo,hi,count) {
  const d=(hi-lo)/Math.max(1,count),unit=10**Math.floor(Math.log10(d))
  const step=([1,2,5].find(n=>n*unit>=d)??10)*unit
  const result=[]
  for (let i=Math.ceil(lo/step);i<=Math.floor(hi/step);i++) result.push(Number((i*step).toPrecision(10)))
  return result
}

// Preserve single-sample peaks without sending long, dense tails to the canvas.
function line(ctx,values,first,last,x0,dx,y) {
  const stride=Math.floor(1/dx)
  if (stride<4) {
    for (let i=first;i<=last;i++) ctx.lineTo(x0+i*dx,y(values[i]))
    return
  }
  for (let i=first;i<=last;i+=stride) {
    const end=Math.min(i+stride,last+1)
    let low=i,high=i
    for (let k=i+1;k<end;k++) {
      if (values[k]<values[low]) low=k
      if (values[k]>values[high]) high=k
    }
    const a=Math.min(low,high),b=Math.max(low,high)
    ctx.lineTo(x0+a*dx,y(values[a]))
    if (b!==a) ctx.lineTo(x0+b*dx,y(values[b]))
  }
  if (last>=first) ctx.lineTo(x0+last*dx,y(values[last]))
}

export class TimePlot {
  constructor(redraw) {
    this.redraw=redraw
    this.input='auto'
    this.reset()
  }
  get duration() { return this.span || this.auto }
  get start() { return this.offset??(this.span?0:this.lead)-this.duration*.05 }

  reset(span=0) {
    this.span=span
    this.offset=null
    this.zoom={}
    this.cancelGesture()
  }
  cancelGesture() {
    clearTimeout(this.gesture?.timer)
    this.gesture=null
  }
  update(series,mode,rate,control) {
    if (this.mode!==mode) this.cancelGesture()
    this.mode=mode
    this.series=series
    this.rate=rate
    this.control=control
    this.panes=mode==='time'?['impulse','step']:[mode]
    const peaks=series.flatMap(({delay=0,recordings})=>recordings?recordings.map(a=>delay+peakTime(a)):[delay])
    this.earliest=series.some(s=>s.recordings)?-limit:0
    this.lead=Math.min(0,...peaks)
    const span=Math.max(0,...peaks)-this.lead+4
    this.auto=windows.find(n=>n*.95>=span)??limit
    control.options[0].textContent='Auto · '+this.auto+' ms'
    this.traces=null
  }
  pan(start) {
    this.span=this.duration
    this.offset=clamp(start,Math.min(this.earliest,-this.duration/2),limit-this.duration)
  }
  magnify(scale,x,y,vertical) {
    if (vertical) {
      const key=this.panes[this.panes.length===2 && y>this.height/2?1:0]
      const z=this.zoom[key]
      const factor=clamp(z.factor*scale,1,1024)
      const fraction=clamp((y-z.top)/z.h,0,1)
      z.offset=clamp(z.offset+fraction*(1/z.factor-1/factor),0,1-1/factor)
      z.factor=factor
    } else {
      const next=clamp(this.duration/scale,windows[0],limit)
      if (next===this.duration) return
      const fraction=clamp((x-this.left)/this.width,0,1)
      const start=this.start+(this.duration-next)*fraction
      this.span=next
      this.pan(start)
    }
  }
  scroll(dx,dy,e) {
    const {ctrlKey,shiftKey,offsetX,offsetY}=e
    if (!dx && !dy) return false
    if (ctrlKey) {
      // Chromium reports a pinch as Ctrl+wheel with a logarithmic delta.
      this.cancelGesture()
      this.magnify(Math.exp(-dy/100),offsetX,offsetY,shiftKey)
      return true
    }
    const sample={dx,dy,offsetX,offsetY}
    if (this.input!=='auto') return this.applyScroll(sample,this.input==='mouse' && (!dx || shiftKey),shiftKey)

    const now=e.timeStamp??performance.now()
    let g=this.gesture
    if (g?.pending && now-g.start>=sampleWindow) this.finishSampling()
    if (!g || (!e.momentum && (g.momentum || now-g.last>gestureGap))) {
      g=this.gesture={start:now,vertical:shiftKey,pending:[]}
    }
    g.last=now
    g.momentum=e.momentum
    if (!g.pending) return this.applyScroll(sample,g.wheel,g.vertical)

    // Keep each cursor position: successive zooms can have different anchors.
    const pixels=Math.abs(dy||dx)
    const ticks=Math.abs(e.wheelDeltaY || e.wheelDeltaX || e.wheelDelta || 0)
    g.pending.push({...sample,pixels,ticks})
    if (e.momentum || (dx && (!g.vertical || dy))) return this.flush(false)
    // A smooth 40 px swipe can also report 120 legacy wheel units.
    if (e.deltaMode || (ticks && ticks%120===0 && Math.abs(ticks-3*pixels)>1)) return this.flush(true)
    if (g.pending.length===3) return this.flush()
    if (g.pending.length===1) g.timer=setTimeout(()=>this.finishSampling(),sampleWindow)
    return false
  }
  finishSampling() {
    if (this.flush()) this.redraw?.()
  }
  flush(wheel) {
    const g=this.gesture
    clearTimeout(g.timer)
    g.wheel=wheel??looksLikeWheel(g.pending)
    let changed=false
    for (const sample of g.pending) {
      if (this.applyScroll(sample,g.wheel,g.vertical)) changed=true
    }
    g.pending=null
    return changed
  }
  applyScroll({dx,dy,offsetX,offsetY},wheel,vertical) {
    if (!wheel) {
      if (!dx) return false
      this.pan(this.start+dx*this.duration/this.width)
    } else {
      // Shift can redirect a mouse wheel to the horizontal axis.
      const delta=dy || (vertical && dx)
      if (!delta) return false
      this.magnify(2**(-delta/360),offsetX,offsetY,vertical)
    }
    return true
  }
  draw(ctx,W,H) {
    const left=57,width=W-left-20,bottom=H-24
    const {start,duration,span,control}=this,end=start+duration
    const custom=span && !windows.includes(span)
    if (custom) control.options[1].textContent=format(span)+' ms'
    control.value=custom?'custom':span
    const x=t=>left+width*(t-start)/duration
    Object.assign(this,{left,width,height:H,bottom,x})
    // Keep the entire prefix for the integrator when panning through a tail.
    const extent=Math.max(end,-start,this.auto)
    if (!this.traces || extent>this.until) {
      this.bounds={}
      this.until=Math.min(limit,extent+duration)
      const seconds=this.until/1000
      this.traces=this.series.map(s=>{
        const trace=s.fn.impulse?s.fn.impulse(seconds):
          estimateImpulse(s.fn,Math.min(s.rate??this.rate,this.rate),seconds,s.recordings)
        const {samples,rate,origin}=trace
        return {...s,impulse:samples,step:stepResponse(samples),rate,origin}
      })
    }
    const traces=this.traces.map(s=>{
      const first=Math.max(0,Math.floor(start*s.rate/1000+s.origin))
      const last=Math.min(s.impulse.length-1,Math.ceil(end*s.rate/1000+s.origin))
      return {...s,first,last}
    })
    ctx.font='11px ui-monospace, Menlo, monospace'
    const times=ticks(start,end,width/65)
    const h=(bottom-4)/this.panes.length-22
    for (const [j,key] of this.panes.entries()) {
      const top=22+j*(h+22)
      // Keep amplitude stable when a peak leaves the visible time window.
      if (!this.bounds[key]) {
        let lo=0,hi=0
        for (const t of traces) for (let i=0;i<t[key].length;i++) {
          lo=Math.min(lo,t[key][i])
          hi=Math.max(hi,t[key][i])
        }
        const pad=Math.max(hi-lo || 1,1e-12)*.08
        this.bounds[key]={max:hi+pad,range:hi-lo+2*pad}
      }
      const z=this.zoom[key]??={factor:1,offset:0}
      Object.assign(z,{top,h})
      const {max,range}=this.bounds[key],hi=max-range*z.offset,lo=hi-range/z.factor
      const y=v=>top+h*(hi-v)/(hi-lo)
      ctx.textAlign='left'
      ctx.fillStyle='#b8c5d5'
      ctx.fillText(names[key]+(z.factor>1?' ×'+format(z.factor):''),left,top-6)
      ctx.textAlign='center'
      for (const t of times) {
        ctx.fillStyle=t===0?'#525e6c':'#2a313b'
        ctx.fillRect(Math.round(x(t)),top,1,h)
        ctx.fillStyle='#a2afbf'
        if (j===this.panes.length-1) ctx.fillText(t+' ms',Math.min(x(t),W-32),H-6)
      }
      ctx.textAlign='right'
      for (const v of ticks(lo,hi,h/32)) {
        ctx.fillStyle=v===0?'#525e6c':'#2a313b'
        ctx.fillRect(left,Math.round(y(v)),width,1)
        ctx.fillStyle='#a2afbf'
        ctx.fillText(format(v),left-7,y(v)+4,left-9)
      }
      ctx.save()
      ctx.beginPath()
      ctx.rect(left,top,width,h)
      ctx.clip()
      for (const t of traces) {
        const dx=width*1000/(duration*t.rate),x0=x(-t.origin*1000/t.rate)
        ctx.strokeStyle=ctx.fillStyle=t.color
        ctx.lineWidth=t.primary?2.1:t.faint?1:1.55
        ctx.setLineDash(t.dash?[5,4]:[])
        ctx.beginPath()
        if (!t.first) {
          ctx.moveTo(left,y(0))
          ctx.lineTo(Math.max(left,x0-dx),y(0))
        }
        line(ctx,t[key],t.first,t.last,x0,dx,y)
        ctx.stroke()
        if (dx>=9) for (let i=t.first;i<=t.last;i++) {
          ctx.beginPath()
          ctx.arc(x0+i*dx,y(t[key][i]),2.2,0,2*Math.PI)
          ctx.fill()
        }
      }
      ctx.restore()
    }
  }
  tip(px,py) {
    if (px<this.left || px>this.left+this.width || py>this.bottom) return null
    let ms=this.start+(px-this.left)*this.duration/this.width
    const ref=this.traces.find(s=>s.primary)??this.traces[0]
    if (!ref) return null
    // At wide zoom, a single pixel may contain many samples. Keep onsets readable.
    const starts=[0,...this.traces.map(s=>-s.origin*1000/s.rate)]
    ms=starts.find(t=>Math.abs(this.x(t)-px)<=.5)??ms
    const n=Math.round(ms*ref.rate/1000+ref.origin)-ref.origin
    const time=n*1000/ref.rate
    const rows=this.traces.filter(s=>!s.faint).map(s=>{
      const i=Math.round(time*s.rate/1000+s.origin)
      const cells=this.panes.map(k=>'<b>'+format(s[k][i]??0)+'</b>').join('')
      return `<div><span style="color:${s.color}">${esc(s.name)}</span>${cells}</div>`
    })
    const labels=this.panes.map(k=>'<b>'+names[k]+'</b>').join('')
    return {x:this.x(time),html:`<div><strong>${time.toFixed(4)} ms</strong>${labels}</div>${rows.join('')}`}
  }
}
