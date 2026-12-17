import { magnitude, phase, hasGain, isLR4, slots, hannAverage } from './dsp.mjs'
import { esc } from './ui.mjs'

export const colors=['#b29aff','#44dfc5','#f8ae5b','#a793ff']
export const smoothingOptions=selected=>[0,48,24,12,6,3,2,1].map(n=>
  `<option value="${n}" ${n===selected?'selected':''}>${n?(n===1?'1':'1/'+n)+' oct':'Off'}</option>`).join('')
const freq=[20,30,40,50,60,70,80,90,100,150,200,300,400,500,600,700,800,900,
  1000,1500,2000,3000,4000,5000,6000,7000,8000,9000,10000,15000,20000]
const label=f=>f>=1000?f/1000+'k':String(f)
const clamp=(v,l,h)=>Math.max(l,Math.min(h,v))
const adjustable=f=>!isLR4(f.type) && !f.xo

// A single pixel can cover many turns of phase for a delayed output.
// Subdivide only where the delay alone would advance more than 60°.
export function plotGrid(width,delayMs) {
  const hz=[20]
  const count=Math.ceil(width)
  for (let i=1;i<=count;i++) {
    const start=hz.at(-1),end=20*1000**(i/count)
    const n=Math.max(1,Math.ceil((end-start)*delayMs*.006))
    for (let j=1;j<=n;j++) hz.push(start+(end-start)*j/n)
  }
  return hz
}

// Average dB on a fixed log grid. The Hann window has half-height width
// 1/divisions octave and extends past the plot edges where data is available.
export function smoothMagnitude(response,divisions) {
  const density=384, radius=density/divisions
  // Wide windows need fewer output points. Keep the input resolution fixed.
  const stride=Math.max(1,radius/16)
  const count=Math.ceil(Math.log2(1000)*density/stride)+1
  const average=hannAverage(radius)
  const db=Array.from({length:count*stride+2*radius},(_,i)=>{
    const z=response(20*2**((i-radius)/density))
    return z && magnitude(z)
  })
  const levels=Array.from({length:count},(_,i)=>average(db,i*stride+radius))
  return hz=>{
    const pos=Math.log2(hz/20)*density/stride,i=Math.floor(pos)
    const a=levels[i],b=levels[i+1]
    return a==null || b==null ? a??b : a+(b-a)*(pos-i)
  }
}

function reading(s,hz) {
  const z=s.fn(hz)
  if (!z) return null
  const db=magnitude(z)
  return {db:s.smoothed?.(hz)??db,angle:s.noPhase||db<-200?null:phase(z)}
}

// A handle represents its own settings, never the level of a path or nearby filter.
export function position(f) {
  return [f.frequency,hasGain(f.type)?f.gain:0]
}

export function adjustment({f,x0,y0,wing},px,py,w,h,range) {
  if (f.xo) return {}
  if (wing) return {q:f.q*2**((x0-px)*wing*9/w)}
  const change={frequency:clamp(f.frequency*1000**((px-x0)/w),20,20000)}
  if (hasGain(f.type)) change.gain=f.gain+(y0-py)*range/h
  return change
}

export class Plot {
  constructor(node,onDrag) {
    this.canvas=node.querySelector('canvas')
    this.readout=node.querySelector('#readout')
    this.cursor=node.querySelector('#cursor')
    this.onDrag=onDrag
    new ResizeObserver(()=>this.draw()).observe(node)
    const canvas=this.canvas
    canvas.onpointermove=e=>this.move(e)
    canvas.onpointerleave=()=>this.hide()
    canvas.onpointerdown=e=>{
      if (e.button!==0) return
      if (document.activeElement.matches('.number input')) document.activeElement.blur()
      if (this.time) {
        this.time.cancelGesture()
        this.pan={px:e.offsetX,start:this.time.start}
        canvas.setPointerCapture(e.pointerId)
        this.hide()
        return
      }
      const pt=this.hit(e)
      if (!pt) return
      this.hide()
      if (pt.f.xo) { onDrag('select',pt.f); return }
      this.drag={...pt,x0:e.offsetX,y0:e.offsetY}
      canvas.setPointerCapture(e.pointerId)
      onDrag('start',pt.f)
    }
    canvas.ondblclick=e=>{
      if (this.time) {
        this.time.reset()
        this.draw()
        return
      }
      if (!this.editable || this.hit(e) || e.offsetX<this.left || e.offsetX>this.left+this.w ||
        e.offsetY<this.top || e.offsetY>this.top+this.h) return
      const hz=20*1000**((e.offsetX-this.left)/this.w)
      const gain=this.scale-(e.offsetY-this.top)*this.range/this.h
      onDrag('insert',null,{frequency:hz,gain})
    }
    const finish=e=>{
      this.pan=null
      if (!this.drag) return
      this.drag=null
      this.hide()
      canvas.releasePointerCapture(e.pointerId)
      onDrag(e.type==='pointerup'?'end':'cancel')
    }
    canvas.onpointerup=finish
    canvas.onpointercancel=finish
    canvas.onlostpointercapture=finish
    // WebKit exposes a cumulative pinch scale instead of Ctrl+wheel.
    let pinch
    canvas.addEventListener('gesturestart',e=>{
      if (!this.time) return
      e.preventDefault()
      this.time.cancelGesture()
      pinch=e.scale
    },{passive:false})
    canvas.addEventListener('gesturechange',e=>{
      if (!this.time || !pinch) return
      e.preventDefault()
      const {left,top}=canvas.getBoundingClientRect()
      this.time.magnify(e.scale/pinch,e.clientX-left,e.clientY-top,e.shiftKey)
      pinch=e.scale
      this.redrawTime()
    },{passive:false})
    canvas.addEventListener('gestureend',e=>{
      if (pinch) e.preventDefault()
      pinch=null
    },{passive:false})
    canvas.addEventListener('wheel',e=>{
      const unit=e.deltaMode===1?16:e.deltaMode===2?canvas.clientHeight:1
      const dx=e.deltaX*unit,dy=e.deltaY*unit
      if (this.time) {
        e.preventDefault()
        if (pinch || this.pan) return
        if (this.time.scroll(dx,dy,e)) this.redrawTime()
        return
      }
      const pt=this.hit(e)
      const delta=e.shiftKey && Math.abs(dx)>Math.abs(dy)?dx:dy
      if (!pt || this.drag || !adjustable(pt.f) || e.ctrlKey || !delta) return
      if (document.activeElement.matches('.number input')) document.activeElement.blur()
      e.preventDefault()
      const scale=e.shiftKey ? .0001 : .0008
      onDrag('wheel',pt.f,{q:pt.f.q*Math.exp(-delta*scale)})
      this.tip(e,pt.f.id)
    },{passive:false})
  }

  redrawTime() {
    if (this.frame) return
    this.hide()
    this.frame=requestAnimationFrame(()=>{
      this.frame=null
      if (this.time) this.draw()
    })
  }
  hide() { this.readout.hidden=this.cursor.hidden=true }
  hit(e) {
    return this.handles?.find(pt=>Math.hypot(pt.x-e.offsetX,pt.y-e.offsetY)<(pt.wing?9:12))
  }
  move(e) {
    if (this.time) {
      const {time,pan}=this
      this.canvas.style.cursor=pan?'grabbing':'crosshair'
      if (pan) {
        time.pan(pan.start+(pan.px-e.offsetX)*time.duration/time.width)
        this.redrawTime()
        return
      }
      const tip=time.tip(e.offsetX,e.offsetY)
      return tip?this.showTip(e,tip.x,tip.html):this.hide()
    }
    if (!this.w) return
    if (this.drag) {
      const values=adjustment(this.drag,e.offsetX,e.offsetY,this.w,this.h,this.range)
      if ('gain' in values) values.gain=clamp(values.gain,this.scale-this.range,this.scale)
      this.onDrag('move',this.drag.f,values)
      return
    }
    const pt=this.hit(e)
    this.canvas.style.cursor=pt?.wing?'ew-resize':pt?.f.xo?'pointer':pt?'grab':'crosshair'
    this.tip(e,pt?.f.id)
  }
  tip(e,id) {
    const px=e.offsetX,py=e.offsetY
    const f=this.filters.find(f=>f.id===id)
    const hz=f?.frequency??20*1000**((px-this.left)/this.w)
    if (!f && (hz<20 || hz>20000 || py<0 || py>this.bottom)) return this.hide()
    const rows=this.series.flatMap(s=>{
      if (s.faint) return []
      const point=reading(s,hz)
      if (!point) return []
      const angle=point.angle===null?'—':point.angle.toFixed(1)+'°'
      return [`<div><span style="color:${s.color}">${esc(s.name)}</span><b>${point.db.toFixed(2)} dB</b><b>${angle}</b></div>`]
    })
    const gain=f&&hasGain(f.type)?` · ${Number(f.gain.toFixed(3))} dB`:''
    const q=f&&adjustable(f)?` · Q ${Number(f.q.toFixed(4))}`:''
    const weight=this.band?.weight && hz>=this.band.range[0] && hz<=this.band.range[1]?
      ' · Weight '+Math.round(100*this.band.weight(hz))+'%':''
    this.showTip(e,this.x(hz),`<strong>${hz.toFixed(1)} Hz${gain}${q}${weight}${f?.xo?' · Fixed':''}</strong>${rows.join('')}`)
  }
  showTip(e,x,html) {
    const px=e.offsetX,py=e.offsetY,box=this.readout
    box.innerHTML=html
    this.cursor.style.left=x+'px'
    this.cursor.hidden=box.hidden=false
    box.style.left=clamp(px+box.offsetWidth+15>this.canvas.clientWidth?px-box.offsetWidth-15:px+15,0,this.canvas.clientWidth-box.offsetWidth)+'px'
    box.style.top=clamp(py+12,0,this.canvas.clientHeight-box.offsetHeight)+'px'
  }

  update(series,filters,selected,color,scale,time,band) {
    if (this.time && this.time!==time) this.time.cancelGesture()
    Object.assign(this,{series,filters:filters??[],editable:!!filters,selected,color,scale,time,band})
    this.hide()
    this.draw()
  }
  draw() {
    if (!this.series) return
    const {canvas,series,scale}=this
    const W=canvas.clientWidth,H=canvas.clientHeight,dpr=window.devicePixelRatio || 1
    if (W<90 || H<90) return
    const width=Math.round(W*dpr),height=Math.round(H*dpr)
    if (canvas.width!==width) canvas.width=width
    if (canvas.height!==height) canvas.height=height
    const ctx=canvas.getContext('2d')
    ctx.setTransform(dpr,0,0,dpr,0,0)
    ctx.clearRect(0,0,W,H)
    if (this.time) return this.time.draw(ctx,W,H)
    const left=44,top=14,w=W-left-20,bottom=H-24
    const gap=H>350?25:18,h=Math.round((bottom-top-gap)*.67)
    const x=hz=>left+w*Math.log10(hz/20)/3
    const max=scale, min={6:-60,12:-18,18:-36,36:-36}[scale], range=max-min
    const y=db=>top+h*(max-db)/range
    Object.assign(this,{w,h,top,left,x,range,bottom})
    const normal=plotGrid(w,0)
    const values=series.map(s=>{
      const grid=s.delay ? plotGrid(w,s.delay) : normal
      return grid.map(hz=>[x(hz),reading(s,hz)])
    })
    const labels=w<340?[20,50,100,200,500,1000,2000,5000,20000]:
      w<550?[20,50,100,200,500,1000,2000,5000,10000,20000]:
      [20,30,50,100,200,300,500,1000,2000,3000,5000,10000,20000]

    const pane=(isPhase,t,height,lo,hi,step)=>{
      const ordinate=v=>t+height*(hi-v)/(hi-lo)
      ctx.font='11px ui-monospace, Menlo, monospace'
      ctx.textAlign='center'
      for (const hz of freq) {
        const xp=Math.round(x(hz))+.5
        ctx.fillStyle=labels.includes(hz)?'#2a313b':'#1f262f'
        ctx.fillRect(xp,t,1,height)
        if (labels.includes(hz) && isPhase) {
          ctx.fillStyle='#a2afbf'
          ctx.fillText(label(hz)+(hz===20000?' Hz':''),xp-(hz===20000?4:0),H-6)
        }
      }
      ctx.textAlign='right'
      for (let db=hi;db>=lo;db-=step) {
        const yp=Math.round(ordinate(db))+.5
        ctx.fillStyle=db===0?'#525e6c':'#2a313b'
        ctx.fillRect(left,yp,w,1)
        ctx.fillStyle='#a2afbf'
        ctx.fillText((db>0?'+':'')+db+(isPhase?'°':db===0?' dB':''),left-8,yp+4)
      }
      ctx.save()
      ctx.beginPath()
      ctx.rect(left,t,w,height)
      ctx.clip()
      if (this.band) {
        const [from,to]=this.band.range.map(x)
        ctx.fillStyle='#4be1c40a'
        ctx.fillRect(from,t,to-from,height)
        ctx.fillStyle='#4be1c46b'
        for (const px of [from,to]) ctx.fillRect(px,t,1,height)
        if (this.band.weight) {
          ctx.fillStyle='#ffae60'
          for (let px=Math.ceil(from);px<to;px++) {
            const weight=this.band.weight(20*1000**((px-left)/w))
            if (weight===1) continue
            ctx.globalAlpha=.28*(1-weight)
            ctx.fillRect(px,t,1,height)
          }
          ctx.globalAlpha=1
        }
      }
      series.forEach((s,j)=>{
        if (isPhase && s.noPhase) return
        const line=new Path2D()
        let prev=null,lastX
        for (const [px,point] of values[j]) {
          const v=!point?null:isPhase?point.angle:point.db
          if (v!==null) {
            if (prev===null) line.moveTo(px,ordinate(v))
            else {
              if (isPhase && Math.abs(prev-v)>180) {
                const edge=prev>0?180:-180
                const span=v-prev+2*edge
                const wrap=lastX+(px-lastX)*(span?(edge-prev)/span:.5)
                line.lineTo(wrap,ordinate(edge))
                line.moveTo(wrap,ordinate(-edge))
              }
              line.lineTo(px,ordinate(v))
            }
          }
          prev=v
          lastX=px
        }
        if (s.fill && !isPhase) {
          const area=new Path2D(line)
          area.lineTo(left+w,t+height)
          area.lineTo(left,t+height)
          area.closePath()
          const g=ctx.createLinearGradient(0,t,0,t+height)
          g.addColorStop(0,s.color+'2f')
          g.addColorStop(1,s.color+'02')
          ctx.fillStyle=g
          ctx.fill(area)
        }
        ctx.strokeStyle=s.color
        ctx.lineWidth=s.primary?2.3:s.faint?1:1.6
        ctx.setLineDash(s.dash?[5,4]:[])
        ctx.stroke(line)
      })
      ctx.restore()
    }
    const step=scale===6 ? 6 : h<180 ? (range===30?10:18) : (range===72 && h<265?12:6)
    pane(false,top,h,min,max,step)
    pane(true,top+h+gap,bottom-top-h-gap,-180,180,bottom-top-h-gap<100?180:90)
    this.handles=[]
    const layout=slots(this.filters)
    for (const f of this.filters) {
      if (!f.enabled || f.type==='BQ' || f.frequency<20 || f.frequency>20000) continue
      const [hz,gain]=position(f)
      const xp=x(hz),yp=y(gain)
      if (gain<min || gain>max) continue
      this.handles.push({f,x:xp,y:yp,n:layout.indexOf(f)+1})
    }
    this.handles.sort((a,b)=>Number(b.n===this.selected)-Number(a.n===this.selected))
    ctx.textAlign='center'
    ctx.font='bold 11px system-ui, sans-serif'
    const pts=this.handles.slice().reverse()
    for (const pt of pts) {
      const {x:xp,y:yp,f,n}=pt
      const active=f===layout[this.selected-1]
      const color=f.xo?'#ffd391':this.color
      if (active && adjustable(f)) {
        const offset=clamp(w*Math.asinh(.5/f.q)/Math.log(1000),23,w*.32)
        for (const wing of [-1,1]) {
          const end=xp+wing*offset
          if (end<left-10 || end>left+w+10) continue
          ctx.fillStyle=color
          ctx.fillRect(xp,yp-.5,end-xp,1)
          ctx.fillRect(end-2,yp-6,4,12)
          this.handles.push({x:end,y:yp,f,wing})
        }
      }
      ctx.beginPath()
      if (f.xo) ctx.roundRect(xp-10,yp-10,20,20,4)
      else ctx.arc(xp,yp,10,0,2*Math.PI)
      ctx.fillStyle=active?color:'#12181f'
      ctx.fill()
      ctx.strokeStyle=color
      ctx.lineWidth=1.6
      ctx.stroke()
      ctx.fillStyle=active?'#0c1719':color
      ctx.fillText(n,xp,yp+4)
    }
  }
}
