import test from 'node:test'
import assert from 'node:assert/strict'
import { fusionHid, parseStatus, parseIdentity, parseConfiguration } from '../src/drivers/fusion-hid.mjs'
import { driverFor, defaultProfile } from '../src/drivers.mjs'
import { HidSession, checkInterface, hidSupport } from '../src/webhid.mjs'
import { monitor, devicePanel } from '../src/monitor.mjs'
import { deviceSummary } from '../src/device-setup.mjs'
import { projectSetup, deviceValues } from '../src/drivers/fusion-settings.mjs'
import { compareSettings, comparisons, pendingRows, transferSelection, newFromDevice, syncPlan } from '../src/sync.mjs'
import { createProject, readProject, newFilter, applyCrossover } from '../src/project.mjs'
import { newCrossover } from '../src/crossover.mjs'
import { limiter as limiterMath, editLimiter, coefficientWord, commonEQBytes, coefficientBytes } from '../src/drivers/fusion.mjs'
import { limiter } from '../src/limiter.mjs'
import { resumeDevices } from '../src/devices.mjs'
import { rememberTab, restoredTab, storeProject } from '../src/storage.mjs'

// FA503 captures. The 1/build1 triplet comes from hyretro's 2026-09-23 stock read.
// The second triplet was captured after installing 1.51. No serial records included.
const early=[
  '061601013a030f0f0f13131503050100000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000',
  '05010160f00000000f09000201010100000000000060f0000000000000000000000000000000000000000000000000000000010060f00026280000000080da00',
  '66000000000100000001050916010141001000001f85ab021f85ab02295c0f0557ecff0057ecff0057ecff00b9fcff00b9fcff00b9fcff002828281414140000',
]
const stock=[
  '061601326a030f0f0f20202003050101003300000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000',
  '05010160f00000000f08000201010100000000000060f000ffffff0000000000000000ffff00000000000000000000000000010060f0002a2a0000400080da00',
  '66000000000000000000050916010141001000001f85ab021f85ab02295c0f0557ecff0057ecff0057ecff00b9fcff00b9fcff00b9fcff002828281414140000',
]
const decode=hex=>new Uint8Array(Buffer.from(hex,'hex'))
const text=value=>new Uint8Array(Buffer.from(value,'latin1'))
function reports(capture=stock) {
  const [identity,status,configuration]=capture.map(decode)
  const memory=value=>{
    const report=new Uint8Array(64)
    report.set([0x65,32])
    report.set(text(value),2)
    return report
  }
  const header=memory('FusionAmp')
  header.set([1,0,capture===stock?51:0,0],18)
  return {identity,status,configuration,header,serial:memory('TEST-ONLY-123'),product:memory('FA503'),oem:memory('')}
}

const filter={vendorId:0x04d8,productId:0xff89,usagePage:0xff00,usage:1}
function descriptor(count=64) {
  const report=()=>[{reportId:0,items:[{reportSize:8,reportCount:count}]}]
  return {usagePage:0xff00,usage:1,inputReports:report(),outputReports:report()}
}

class Board extends EventTarget {
  constructor(capture) {
    super()
    Object.assign(this,{...filter,collections:[descriptor()],productName:'FusionAmp',opened:false,
      data:reports(capture),sent:[],respond:name=>this.reply(this.data[name])})
  }
  async open() { this.opened=true }
  async close() { this.opened=false }
  async sendReport(id,packet) {
    assert.equal(id,0)
    assert.equal(packet.length,64)
    const name=({6:{1:'identity',2:'status',3:'configuration'},
      101:{0:'serial',32:'product',64:'oem',128:'header'}})[packet[0]]?.[packet[0]===6?packet[1]:packet[2]]
    assert.ok(name,'Only stock read operations are allowed')
    if (packet[0]===6) assert.ok(packet.slice(2).every(v=>v===0))
    else assert.ok(packet[1]===32 && packet[3]===1 && packet.slice(4).every(v=>v===0))
    this.sent.push(name)
    return this.respond(name)
  }
  reply(p,id=0) {
    const bytes=new Uint8Array(p.length+9)
    bytes.set(p,7)
    this.dispatchEvent(Object.assign(new Event('inputreport'),{
      device:this,reportId:id,data:new DataView(bytes.buffer,7,p.length),
    }))
  }
}

class HID extends EventTarget {
  constructor(...devices) { super(); this.devices=devices }
  async requestDevice({filters}) { assert.deepEqual(filters,[filter]); return this.devices }
  unplug(device) { this.dispatchEvent(Object.assign(new Event('disconnect'),{device})) }
}

function session(t,timeout=500) {
  const link=new HidSession(fusionHid,()=>{},timeout)
  t.after(()=>link.close())
  return link
}

test('replays 1.51 identity, status and configuration independently of the project',async t=>{
  const d=new Board(),link=session(t)
  const project=createProject(),before=JSON.stringify(project)
  assert.ok(await link.connect(new HID(d)))
  assert.deepEqual(d.sent,['identity','status','configuration','header','serial','product','oem'])
  const {identity,status,config,serial}=link.state
  assert.deepEqual(identity,{hardware:22,build:50,firmware:'1.51',outputs:3,amp:5,third:true})
  assert.equal(serial,'TEST-ONLY-123')
  assert.equal(config.model,'FA503')
  assert.equal(config.amplifier,'NC502MP')
  assert.equal(config.fanEnabled,true)
  assert.equal(config.stereo,false)
  assert.equal(config.outputs[2].threshold,0x050f5c29/2**24)
  assert.deepEqual([config.outputs[0].ohms,config.outputs[0].watts],[4,100])
  assert.deepEqual([status.preset,status.volume,status.applied,status.input,status.active,status.signal],[1,-40,-40,'XLR','XLR',false])
  assert.deepEqual(status.temperatures,[42,42])
  assert.match(devicePanel(project.modules[0],link),/Device reports 3 outputs. Project uses 2/)
  assert.match(deviceSummary(link,project.modules[0]),/TEST-ONLY-123/)
  assert.match(monitor(link.state,driverFor(defaultProfile.id)),/No faults/)
  assert.equal(JSON.stringify(project),before)
})

test('FA503 keeps all limiter words separate from driver ratings and only edits the requested value',async t=>{
  const d=new SystemBoard(),link=session(t),p=createProject({outputs:3})
  assert.ok(await link.connect(new HID(d)))
  const {config}=link.state
  newFromDevice(p,0,link.state)
  const m=p.modules[0],s=m.system,html=devicePanel(m,link)
  assert.equal(s.amp,5)
  assert.equal(s.bridged,false)
  assert.deepEqual(s.limiters,config.outputs)
  for (const [ch,power] of [[1,'86.41'],[2,'86.41'],[3,'87.72']]) {
    const v=limiterMath.values(s,ch)
    assert.equal(v.power.toFixed(2),power)
    assert.equal(v.watts,100)
    assert.equal(v.mismatch,true)
    assert.equal(v.attack,.025/(1-0x00ffec57/2**24))
    assert.equal(v.release,5+.0048/(1-0x00fffcb9/2**24))
    assert.ok(html.includes(power))
  }
  assert.match(html,/stored power ratings/)
  assert.match(html,/0\.99994999/)
  assert.match(html,/83\.336/)
  assert.match(html,/100\.984/)
  const next=readProject(JSON.stringify(p))
  limiter({mod:m,mi:0}).apply(next,new Set(['softclip']))
  assert.deepEqual(next.modules[0].system.limiters,config.outputs)
  editLimiter(s,1,'power',100)
  assert.equal(limiterMath.values(s,1).mismatch,false)
  assert.equal(coefficientWord(s.limiters[0].threshold),0x02df4991)
  assert.deepEqual(s.limiters[0],{...config.outputs[0],threshold:s.limiters[0].threshold})
  editLimiter(s,1,'releaseMs',99.9)
  assert.equal(s.limiters[0].release,1-.0048/(99.9-5))
  assert.equal(coefficientWord(s.limiters[0].release),0x00fffcaf)
  assert.equal(config.outputs[0].release*2**24,0x00fffcb9)
  assert.deepEqual(s.limiters.slice(1),config.outputs.slice(1))
  assert.deepEqual(readProject(JSON.stringify(p)),p)
  assert.equal(d.writes.length,0)
})

test('replays the earlier board and keeps its unknown StereoDSP flag separate',async t=>{
  const d=new Board(early),link=session(t)
  assert.equal(parseIdentity(d.data.identity).firmware,null)
  assert.ok(await link.connect(new HID(d)))
  assert.equal(link.state.identity.build,1)
  assert.equal(link.state.identity.firmware,'1.0')
  assert.equal(link.state.config.stereo,null)
  assert.deepEqual(link.state.status.temperatures,[38,40])
})

test('controller build alone cannot identify 1.51',()=>{
  const {identity}=reports()
  identity[17]=5
  assert.equal(parseIdentity(identity).firmware,'1.50')
  identity.fill(0,15,19)
  assert.equal(parseIdentity(identity).firmware,null)
  identity[3]=4;identity[15]=1;identity[17]=44
  assert.equal(parseIdentity(identity).firmware,'1.44')
  identity[17]=51
  assert.throws(()=>parseIdentity(identity),/Unsupported DSP/)
})

test('all six stock package headers resolve to their release, including 1.50 stored as 1.5',async t=>{
  for (const [build,stored,release] of [[3,33,33],[4,41,41],[4,42,42],[4,44,44],[50,5,50],[50,51,51]]) {
    const link=session(t),d=new Board()
    d.data.identity[3]=build
    d.data.identity.set(build===3?[0,0,0,0]:[1,0,stored,0],15)
    d.data.header[20]=stored
    assert.ok(await link.connect(new HID(d)))
    assert.equal(link.state.identity.firmware,'1.'+release)
    assert.ok(deviceSummary(link,createProject().modules[0]).includes('DSP 1.'+release+' · MCU build '+build))
  }
})

test('empty version words never fabricate a release',async t=>{
  const link=session(t),d=new Board()
  d.data.identity.fill(0,15,19)
  d.data.header.fill(0,18,22)
  assert.ok(await link.connect(new HID(d)))
  assert.equal(link.state.identity.firmware,null)
  assert.match(devicePanel(createProject().modules[0],link),/DSP unknown/)
})

test('descriptor check rejects PSC2, report IDs and non-Fusion USB before opening',async t=>{
  for (const change of [d=>d.collections=[descriptor(32)],d=>d.collections[0].outputReports[0].reportId=1,
    d=>d.collections[0].usage=0,d=>d.productId=0x7031,d=>d.productName='USBi',d=>d.productName='FusionAmp bootloader']) {
    const d=new Board(),link=session(t)
    change(d)
    d.open=()=>assert.fail('Opened an unsupported interface')
    assert.throws(()=>checkInterface(d,fusionHid))
    assert.equal(await link.connect(new HID(d)),false)
    assert.ok(link.error)
    assert.deepEqual(d.sent,[])
  }
})

test('unavailable API, cancelled or denied chooser and multiple selections',async t=>{
  assert.match(hidSupport({}),/HTTPS/)
  assert.match(hidSupport({isSecureContext:true}),/desktop/)
  const d=new Board()
  for (const hid of [new HID(),{requestDevice:()=>Promise.reject(new DOMException('cancel','NotFoundError'))}]) {
    const link=session(t),events=[]
    link.changed=kind=>events.push(kind)
    assert.equal(await link.connect(hid),false)
    assert.ok(!link.error)
    assert.deepEqual(events,[])
  }
  for (const hid of [new HID(d,d),{requestDevice:()=>Promise.reject(new DOMException('deny','SecurityError'))}]) {
    const link=session(t)
    assert.equal(await link.connect(hid),false)
    assert.ok(link.error)
  }
  assert.equal(d.sent.length,0)
})

test('bootloader, PIC32, unknown builds and invalid identities stop after 06 01',async t=>{
  for (const [at,value] of [[2,99],[2,5],[1,0],[3,7],[14,128],[5,0],[17,99]]) {
    const link=session(t),d=new Board()
    d.data.identity[at]=value
    assert.equal(await link.connect(new HID(d)),false)
    assert.deepEqual(d.sent,['identity'])
    assert.ok(link.closed && !d.opened && !link.state)
  }
})

test('invalid reads never publish partial data or issue settings commands',async t=>{
  for (const [key,index,value] of [['status',2,0],['configuration',12,0],['header',18,5],
    ['header',20,5],['serial',1,128],['product',1,31]]) {
    const link=session(t),d=new Board()
    d.data[key][index]=value
    assert.equal(await link.connect(new HID(d)),false)
    assert.equal(d.sent.at(-1),key)
    assert.ok(!d.opened && !link.state)
  }
})

test('malformed report size or ID closes the device',async t=>{
  for (const [size,id] of [[64,1],[63,0],[65,0]]) {
    const d=new Board(),link=session(t)
    d.respond=()=>d.reply(new Uint8Array(size),id)
    assert.equal(await link.connect(new HID(d)),false)
    assert.match(link.error,/Malformed/)
    assert.equal(d.opened,false)
  }
})

test('timeout discards late packets without retry, even if send is stalled',async t=>{
  for (const respond of [()=>{},()=>new Promise(()=>{})]) {
    const d=new Board(),link=session(t,20)
    d.respond=respond
    assert.equal(await link.connect(new HID(d)),false)
    d.reply(d.data.identity)
    assert.match(link.error,/timed out/)
    assert.ok(link.diagnostics().events.some(e=>e.operation==='identity' && e.result==='timeout'))
    assert.equal(await link.refresh(),false)
    assert.deepEqual(d.sent,['identity'])
  }
})

test('per-speaker binding is exclusive and independent through disconnect and reconnect',async t=>{
  const a=new Board(),b=new Board(),left=session(t),right=session(t)
  const hid=new HID(a)
  assert.ok(await left.connect(hid))
  const other=session(t)
  assert.equal(await other.connect(hid),false)
  assert.match(other.error,/already in use/)
  assert.ok(a.opened)
  hid.devices=[b]
  assert.ok(await right.connect(hid))
  a.respond=()=>{}
  const read=left.refresh()
  assert.equal(await left.refresh(),false)
  hid.unplug(a)
  assert.equal(await read,false)
  a.reply(a.data.status)
  assert.ok(!left.state && !a.opened)
  assert.ok(right.state && b.opened && await right.refresh())
  const again=session(t)
  a.respond=name=>a.reply(a.data[name])
  assert.ok(await again.connect(new HID(a)))
})

test('missed background status keeps the session and blocks writes until a fresh poll',async t=>{
  const d=new SystemBoard(),link=session(t,20),events=[]
  assert.ok(await link.connect(new HID(d)))
  link.changed=(kind,reason)=>events.push(reason??kind)
  const before=link.state.status,updated=link.updated
  d.respond=()=>{}
  for (let i=0;i<2;i++) {
    assert.equal(await link.poll(),false)
    assert.ok(link.stale && d.opened && !link.closed)
    assert.equal(link.state.status,before)
    assert.equal(link.updated,updated)
    assert.equal(link.diagnostics().events.at(-1).stage,'reply')
    await assert.rejects(link.apply({mute:true}),/stale/)
    await assert.rejects(link.configure({stereo:true}),/stale/)
    // The scheduler may tick immediately after the timeout. No new read
    // may consume a late reply on that tick.
    assert.equal(await link.poll(),false)
    assert.equal(d.sent.length,8+i)
  }
  d.data.status[2]=2
  d.reply(d.data.status)
  assert.ok(link.stale)
  assert.equal(link.state.status,before)
  assert.equal(link.updated,updated)
  assert.deepEqual(d.sent.slice(7),['status','status'])
  d.respond=name=>d.reply(d.data[name])
  d.data.status[2]=3
  assert.ok(await link.poll())
  assert.equal(link.stale,false)
  assert.equal(link.state.status.preset,3)
  assert.deepEqual(events,['timeout','stale','status'])
  assert.equal(d.writes.length,0)
  assert.ok(await link.apply({mute:true}))
  assert.equal(d.writes.length,1)
})

test('a late send cannot stack polls or release stale state, even with an early reply',async t=>{
  const d=new Board(),link=session(t,20),other=session(t)
  assert.ok(await link.connect(new HID(d)))
  assert.ok(await other.connect(new HID(new Board())))
  const {promise,resolve}=Promise.withResolvers()
  d.respond=name=>{ d.reply(d.data[name]); return promise }
  assert.equal(await link.refresh(),false)
  assert.equal(link.diagnostics().events.at(-1).stage,'send')
  assert.ok(link.stale && !link.closed && d.opened)
  assert.ok(await other.refresh())
  assert.equal(await link.poll(),false)
  assert.equal(await link.refresh(),false)
  assert.equal(await link.refresh(true),false)
  assert.deepEqual(d.sent.slice(7),['status'])
  resolve()
  await new Promise(resolve=>setImmediate(resolve))
  assert.ok(link.stale)
  assert.equal(await link.poll(),false)
  assert.deepEqual(d.sent.slice(7),['status'])
  d.respond=name=>d.reply(d.data[name])
  assert.ok(await link.refresh(true))
  assert.equal(link.stale,false)
})

test('a physical disconnect while status is stale still releases the session',async t=>{
  const d=new Board(),link=session(t,20),hid=new HID(d)
  assert.ok(await link.connect(hid))
  d.respond=()=>{}
  assert.equal(await link.refresh(),false)
  hid.unplug(d)
  assert.ok(link.closed && !link.state && !d.opened)
  assert.equal(await link.refresh(),false)
  assert.match(link.error,/disconnected/)
  assert.deepEqual(link.diagnostics().events.slice(-2).map(e=>[e.operation,e.result]),
    [['status','timeout'],['close','failed']])
})

test('a missing status during a snapshot, preflight or write verification remains fatal',async t=>{
  for (const stage of ['snapshot','preflight','verification']) {
    const d=new ControlBoard(),link=session(t,20)
    assert.ok(await link.connect(new HID(d)))
    d.respond=name=>{
      if (name==='status' && (stage!=='verification' || d.writes.length)) return
      d.reply(d.data[name])
    }
    if (stage==='snapshot') assert.equal(await link.refresh(true),false)
    else await assert.rejects(link.apply({mute:true}),/timed out/)
    assert.ok(link.closed && !link.state && !d.opened)
    assert.equal(!!link.unverified,stage==='verification')
    assert.equal(await link.refresh(),false)
    assert.equal(d.writes.length,stage==='verification'?1:0)
  }
})

test('malformed status removes the previous snapshot, and never starts another request',async t=>{
  const link=session(t),d=new Board()
  assert.ok(await link.connect(new HID(d)))
  d.data.status[2]=0
  assert.equal(await link.refresh(),false)
  assert.equal(link.state,null)
  assert.equal(d.opened,false)
  assert.equal(await link.refresh(),false)
  assert.equal(d.sent.length,8)
  assert.doesNotMatch(deviceSummary(link,createProject().modules[0]),/TEST-ONLY-123/)
})

test('closing a project invalidates a delayed choice',async t=>{
  const d=new Board(),link=session(t)
  const {promise,resolve}=Promise.withResolvers()
  const pending=link.connect({requestDevice:()=>promise})
  await link.close()
  resolve([d])
  assert.equal(await pending,false)
  assert.equal(d.sent.length,0)
})

test('a late open cannot close a new session or start a read after cancellation',async t=>{
  const d=new Board(),first=session(t),second=session(t)
  const {promise,resolve}=Promise.withResolvers(),events=[]
  first.changed=kind=>events.push(kind)
  d.open=async()=>{ await promise; d.opened=true }
  const opening=first.connect(new HID(d))
  assert.deepEqual(events,[])
  await Promise.resolve()
  assert.deepEqual(events,['opening'])
  const closing=first.close()
  assert.equal(await second.connect(new HID(d)),false)
  assert.match(second.error,/already in use/)
  resolve()
  await closing
  assert.equal(await opening,false)
  assert.equal(d.opened,false)
  assert.deepEqual(d.sent,[])
  assert.ok(await session(t).connect(new HID(d)))
})

test('unsolicited 05 cannot satisfy another reply type or create a write',async t=>{
  const d=new Board(),link=session(t)
  assert.ok(await link.connect(new HID(d)))
  const msg=d.data.status.slice()
  msg[6]=0x82
  msg[50]=4
  d.reply(msg)
  assert.equal(link.state.status.mute,true)
  assert.equal(link.state.status.active,'S/PDIF')
  assert.deepEqual(link.state.status.muted,[false,true,false])
  d.respond=name=>{
    if (name==='configuration') d.reply(msg)
    d.reply(d.data[name])
  }
  assert.ok(await link.refresh(true))
  assert.equal(link.state.status.active,'S/PDIF')
  assert.equal(d.sent.length,14)
  assert.equal(d.sent.at(-1),'oem')
})

test('bounded diagnostic log excludes serials, USB packets and project strings',async t=>{
  const d=new Board(),link=session(t)
  d.data.oem.set(text('<img onerror=alert()>'),2)
  assert.ok(await link.connect(new HID(d)))
  assert.doesNotMatch(JSON.stringify(link.diagnostics()),/TEST-ONLY|onerror|06160132/)
  assert.match(devicePanel(createProject().modules[0],link),/&lt;img/)
  for (let i=0;i<120;i++) await link.refresh()
  assert.equal(link.diagnostics().events.length,100)
})

test('status retains signed levels, flags, peak limits and unknown raw codes',()=>{
  const {identity,status,configuration}=reports()
  const d=new DataView(status.buffer)
  d.setInt16(3,-1234,true);d.setInt16(21,-20000,true)
  d.setUint16(46,4096,true);d.setUint16(48,0x8000,true)
  status[57]=32;status[58]=4;status[50]=254
  const s=parseStatus(status)
  assert.deepEqual([s.volume,s.startup,s.inputDb,s.outputDb,s.active],[-12.34,null,0,null,'Unknown (254)'])
  assert.match(monitor({identity:parseIdentity(identity),status:s},driverFor(defaultProfile.id)),/I²C bus.*Digital clip/)
  configuration[14]=128
  const config=parseConfiguration(configuration,parseIdentity(identity))
  assert.ok(config.stereo && !config.fanEnabled)
})

// All other fixtures still reject any write, even during polling and setup.
class ControlBoard extends Board {
  writes=[]
  async sendReport(id,p) {
    if (p[0]===0x65 && p[1]===0x42) {
      assert.ok(p.slice(2).every(v=>v===0))
      const read=new Uint8Array(64)
      read.set([0x65,32])
      read[2+0x1c]=this.detector
      this.sent.push('detector')
      return this.reply(read)
    }
    if (p[0]!==5) return super.sendReport(id,p)
    assert.equal(id,0)
    assert.equal(p.length,64)
    this.sent.push('control')
    this.writes.push(p.slice())
    return this.control(p)
  }
  control(p) {
    this.data.status.set(p.subarray(2,5),2)
    this.data.status.set(p.subarray(6,23),6)
    if (p[23]&4) this.detector=this.data.status[27]=p[27]
    this.reply(this.data.status)
  }
}

test('one-field edit preserves fresh unrelated changes and matches the hyretro reference packet',async t=>{
  const d=new ControlBoard(),link=session(t)
  assert.ok(await link.connect(new HID(d)))
  const patch={volumeCdb:-4100}
  const applying=link.apply(patch)
  patch.volumeCdb=500
  await assert.rejects(link.apply({mute:true}),/busy/)
  assert.equal(await link.refresh(),false)
  assert.ok(await applying)
  assert.deepEqual(d.sent.slice(7),['identity','configuration','header','serial','status','control','status'])
  assert.deepEqual(d.writes,[decode('050001fcef0000000f08000201010100000000000060f0'+'00'.repeat(41))])
  assert.equal(link.state.status.volume,-41)
  assert.equal(link.state.status.applied,-40)
  assert.ok(link.diagnostics().events.some(e=>e.operation==='verify' && e.result==='ok'))
  d.data.status[6]=0x82
  d.data.status[12]=0x52
  d.data.status[19]=123
  assert.ok(await link.apply({volumeCdb:-4000}))
  assert.deepEqual(d.writes[1].slice(6,23),d.data.status.slice(6,23))
  assert.equal(link.state.status.mute,true)
  assert.equal(link.state.status.presets[0].code,2)
  assert.equal(link.state.status.presets[2].offset,1.23)
})

test('preset input uses the target nibble and preserves flags, reserved bits and offsets',async t=>{
  const d=new ControlBoard(),link=session(t),p=d.data.status
  p[5]=69;p[6]=0x4a;p[9]=0x19;p[13]=0xf1;p[15]=0x14;p.fill(255,23)
  assert.ok(await link.connect(new HID(d)))
  assert.ok(await link.apply({volumeCdb:-3456,mute:true,ch1:true,ch2:false,ch3:true,preset:2,input:6}))
  // Generated independently using fusion_control.control_from_status.
  assert.deepEqual(d.writes,[decode('05000280f200cd000f19000201f60114000000000060f0'+'00'.repeat(41))])
  const s=link.state.status
  assert.deepEqual(s.muted,[true,false,true])
  assert.ok(s.presets[1].lockSource && s.presets[1].lockVolume && s.presets[1].eq)
  assert.equal(s.presets[1].input,'Optical')
  assert.ok(await link.apply({mute:false,ch1:false,input:0}))
  assert.equal(d.writes[1][6],0x4c)
  assert.equal(d.writes[1][13],0xf0)
})

test('invalid edits and unchanged settings send no control commands',async t=>{
  const d=new Board(),link=session(t)
  assert.ok(await link.connect(new HID(d)))
  for (const patch of [{preset:0},{preset:1.5},{preset:4},{preset:null},{input:-1},{input:8},
    {volumeCdb:1801},{volumeCdb:-9601},{volumeCdb:0.1},{volumeCdb:NaN},{volumeCdb:'0'},
    {mute:1},{ch2:0},{ch4:true},{q23:1},{serial:'x'}])
    await assert.rejects(link.apply(patch))
  assert.equal(await link.apply({}),false)
  assert.equal(await link.apply({volumeCdb:-4000,input:1,mute:false,preset:1}),false)
  d.data.status[14]=15
  await assert.rejects(link.apply({mute:true}),/Unrecognised/)
  assert.ok(link.state && d.opened)
})

test('older firmware, another serial and unknown modules cannot enable controls',async t=>{
  for (const reason of ['old','reference','unknown']) {
    const link=session(t),d=new Board(reason==='old'?early:stock)
    if (reason==='unknown') d.data.configuration[11]=20
    const mod=createProject().modules[0]
    if (reason==='reference') mod.system.serial='OTHER'
    assert.ok(await link.connect(new HID(d)))
    assert.doesNotMatch(devicePanel(mod,link),/usb-apply/)
    await assert.rejects(link.apply({mute:true},link.state.status,mod.system.serial),/stock|serial/i)
    assert.equal(d.sent.length,7)
  }
})

test('channel mutes follow the reported physical banks, independent of the project',async t=>{
  for (const third of [0,1]) {
    const d=new ControlBoard(),link=session(t)
    d.data.identity[5]=1+third
    d.data.identity[14]=d.data.configuration[13]=third
    d.data.configuration[11]=7
    assert.ok(await link.connect(new HID(d)))
    const html=devicePanel(createProject().modules[0],link)
    assert.doesNotMatch(html,/name="ch2"/)
    assert.equal(html.includes('name="ch3"'),!!third)
    await assert.rejects(link.apply({ch2:true}),/Unsupported/)
    if (third) {
      assert.ok(await link.apply({ch3:true}))
      assert.equal(d.writes[0][6],4)
    } else await assert.rejects(link.apply({ch3:true}),/Unsupported/)
  }
})

test('a different board or firmware between preview and apply invalidates the session',async t=>{
  for (const change of [r=>r.serial[2]++,r=>r.configuration[11]--,r=>r.identity[5]--,
    r=>{r.header[20]=r.identity[17]=5}]) {
    const d=new ControlBoard(),link=session(t)
    assert.ok(await link.connect(new HID(d)))
    change(d.data)
    await assert.rejects(link.apply({mute:true}),/identity/)
    assert.ok(link.closed && !d.opened)
    assert.equal(d.writes.length,0)
  }
})

test('refresh cannot silently rebind pending changes to another serial',async t=>{
  const d=new ControlBoard(),link=session(t)
  assert.ok(await link.connect(new HID(d)))
  d.data.serial[2]++
  assert.equal(await link.refresh(true),false)
  assert.match(link.error,/identity/)
  assert.ok(link.closed)
  assert.equal(d.writes.length,0)
})

test('a remote conflict updates the display and requires a new decision without a write',async t=>{
  for (const [index,patch] of [[2,{mute:true}],[3,{volumeCdb:-4100}],[6,{ch1:true}],[13,{preset:2,input:3}]]) {
    const d=new ControlBoard(),link=session(t)
    assert.ok(await link.connect(new HID(d)))
    const base=link.state.status
    d.data.status[index]++
    await assert.rejects(link.apply(patch,base),/changed/)
    assert.deepEqual(link.state.status,parseStatus(d.data.status))
    assert.equal(d.writes.length,0)
    assert.ok(link.state && d.opened)
  }
})

test('a stale 05 during the write is ignored and changing meters do not affect verification',async t=>{
  const d=new ControlBoard(),link=session(t)
  assert.ok(await link.connect(new HID(d)))
  const {promise,resolve}=Promise.withResolvers()
  d.control=()=>{d.reply(d.data.status);resolve()}
  const applying=link.apply({mute:true})
  await promise
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(d.sent.at(-1),'control')
  d.respond=name=>{d.data.status[52]++;d.reply(d.data[name])}
  ControlBoard.prototype.control.call(d,d.writes[0])
  assert.ok(await applying)
  assert.equal(d.writes.length,1)
  assert.equal(d.sent.at(-1),'status')
  assert.ok(link.state.status.mute)
})

test('lost reply, failed send, unplug or independent readback mismatch leaves a single unverified write',async t=>{
  for (const failure of ['timeout','send','unplug','mismatch','malformed']) {
    const d=new ControlBoard(),link=session(t,35),hid=new HID(d)
    assert.ok(await link.connect(hid))
    d.control=p=>{
      if (failure==='unplug') return hid.unplug(d)
      if (failure==='send') throw new Error('Rejected')
      if (failure==='malformed') return d.reply(new Uint8Array(63))
      if (failure==='mismatch') return d.reply(p)
      d.reply(d.data.status)
    }
    await assert.rejects(link.apply({mute:true}),/unverified/)
    if (failure==='mismatch') assert.match(link.error,/differ/)
    d.reply(d.writes[0])
    assert.ok(link.closed && !link.state && !d.opened)
    assert.equal(await link.refresh(),false)
    await assert.rejects(link.apply({mute:false}),/Reconnect/)
    assert.equal(d.writes.length,1)
  }
})

test('unplug during preflight never starts a write or affects another speaker',async t=>{
  const d=new ControlBoard(),other=new ControlBoard(),hid=new HID(d),left=session(t),right=session(t)
  assert.ok(await left.connect(hid))
  assert.ok(await right.connect(new HID(other)))
  d.respond=name=>name==='status'?hid.unplug(d):d.reply(d.data[name])
  await assert.rejects(left.apply({mute:true}))
  assert.ok(left.closed && right.state)
  assert.ok(!left.error.includes('unverified'))
  assert.equal(d.writes.length,0)
  assert.equal(other.writes.length,0)
  assert.ok(await right.apply({mute:true}))
  assert.equal(other.writes.length,1)
})

class SystemBoard extends ControlBoard {
  async sendReport(id,p) {
    if (p[0]!==0x66) return super.sendReport(id,p)
    assert.equal(id,0)
    assert.equal(p.length,64)
    assert.equal(p[1],1)
    this.sent.push('configuration-write')
    this.writes.push(p.slice())
    return this.configure(p)
  }
  configure(p) {
    const {configuration:c,identity:id}=this.data
    c[1]=0x7e // Formatter argument, unrelated to success.
    c.set(p.subarray(10,12),10)
    c.set(p.subarray(13,18),13)
    c.set(p.subarray(20,62),20)
    id[13]=p[10]
    id[14]=p[13]
    id[5]=([3,4].includes(p[10])?1:2)+p[13]
    this.reply(c)
  }
}

test('power options use a fresh 05, preserve unrelated bits and support the last-volume sentinel',async t=>{
  const d=new SystemBoard(),link=session(t),p=d.data.status
  p[9]=0xe6;p[10]=0x43;p[11]=3;p[12]=0x91;p[23]=0xff
  assert.ok(await link.connect(new HID(d)))
  p[3]=0x5d;p[6]=0x82;p[15]=0x18
  const expected=p.slice()
  expected[1]=expected[5]=0
  expected.set([1,255,0xff],7)
  expected.set([0xe0,0xb1],21)
  expected.fill(0,23)
  assert.ok(await link.apply({startupCdb:null,standby:255,standbyMode:1,detect:true,wakeOnLine:true,softclip:true}))
  assert.deepEqual(d.writes,[expected])
  const s=link.state.status
  assert.deepEqual([s.startup,s.standby,s.standbyMode,s.detect,s.wakeOnLine,s.softclip],[null,255,1,true,true,true])
  assert.ok(await link.apply({startupCdb:-3951,standby:1,standbyMode:0,detect:false,wakeOnLine:false,softclip:false}))
  assert.equal(link.state.status.startup,-39.51)
  assert.equal(d.writes[1][9],0xe6)
  assert.equal(d.sent.at(-1),'status')
  assert.equal(d.writes.length,2)
})

test('power conflicts, invalid values and unchanged settings cannot issue a write',async t=>{
  const d=new SystemBoard(),link=session(t)
  assert.ok(await link.connect(new HID(d)))
  for (const patch of [{standby:0},{standby:256},{standby:5.1},{standbyMode:2},{startupCdb:-20000},
    {startupCdb:-9601},{startupCdb:1801},{startupCdb:NaN},{detect:1},{softclip:0},{wakeOnLine:'true'}])
    await assert.rejects(link.apply(patch))
  assert.equal(await link.apply({standby:15,startupCdb:-4000,detect:false}),false)
  d.data.status[8]=42
  await assert.rejects(link.apply({standby:25}),/Standby delay changed/)
  assert.equal(link.state.status.standby,42)
  assert.equal(d.writes.length,0)
})

test('66 writes only defined bytes, preserves fresh raw coefficients, and independently verifies the new target',async t=>{
  const d=new SystemBoard(),link=session(t),c=d.data.configuration
  c.fill(0xfa,1,10);c.fill(0xfb,18,20);c.fill(0xfc,62)
  assert.ok(await link.connect(new HID(d)))
  c[14]=0;c[15]=0xab;c[16]=1;c[17]=0x81
  for (let i=20;i<62;i++) c[i]=(i*19+203)&255
  const expected=c.slice()
  expected.fill(0,2,10);expected[12]=0;expected.fill(0,18,20);expected.fill(0,62)
  expected[1]=1;expected[11]=1;expected[13]=0;expected[14]=128
  const patch={moduleCode:1,third:false,stereo:true}
  const writing=link.configure(patch)
  patch.moduleCode=6
  await assert.rejects(link.apply({mute:true}),/busy/)
  assert.equal(await link.refresh(),false)
  assert.ok(await writing)
  assert.deepEqual(d.writes,[expected])
  assert.deepEqual(d.sent.slice(7),['identity','configuration','header','serial','status','configuration-write',
    'identity','configuration','header','serial'])
  const {identity:id,config}=link.state
  assert.deepEqual([id.third,id.outputs,config.model,config.stereo,config.fanEnabled],[false,2,'OEM',true,false])
  assert.equal(config.peakSetpoint,0x8101)
  assert.ok(await link.refresh(true))
  assert.ok(await link.apply({standby:16}))
  assert.ok(await link.configure({moduleCode:9,third:true,stereo:false,fanEnabled:true}))
  assert.equal(link.state.config.model,'FA503')
  assert.equal(link.state.identity.outputs,3)
  assert.equal(d.writes[2][14],1)
  assert.equal(d.writes.length,3)
  assert.doesNotMatch(JSON.stringify(link.diagnostics()),/TEST-ONLY|FA503|limiter/)
})

test('hardware refuses unsupported targets, serial mismatches, raw writes, invalid flags and fan conflicts',async t=>{
  const d=new SystemBoard(),link=session(t)
  assert.ok(await link.connect(new HID(d)))
  assert.equal(await link.configure({moduleCode:9,third:true,stereo:false,fanEnabled:true}),false)
  for (const patch of [{moduleCode:0},{moduleCode:10},{moduleCode:'1'},{third:1},{stereo:1},{fanEnabled:0},
    {amp:0},{amp:4},{product:'fake'},{temperatureSetpoint:1},{outputs:[]},{packet:[102,1]},{standby:12}])
    await assert.rejects(link.configure(patch))
  await assert.rejects(link.configure({third:false},link.state,'OTHER'),/serial/)
  d.data.configuration[14]=0
  await assert.rejects(link.configure({fanEnabled:false}),/changed/)
  d.data.configuration[14]=2
  await assert.rejects(link.configure({stereo:true}),/flags/)
  assert.equal(d.writes.length,0)
  const old=session(t),other=new SystemBoard(early)
  assert.ok(await old.connect(new HID(other)))
  await assert.rejects(old.configure({third:false}),/1.51/)
  assert.equal(other.writes.length,0)
})

test('xx1 adds only CH3, and a project family cannot choose a stock type or create a missing bank',async t=>{
  const d=new SystemBoard(),link=session(t),{identity:id,configuration:c}=d.data
  id[5]=1;id[13]=c[10]=4;id[14]=c[13]=0;c[11]=7
  assert.ok(await link.connect(new HID(d)))
  const mod=createProject().modules[0],s=mod.system
  assert.throws(()=>projectSetup(link.state,s,true),/physical banks/)
  const power=projectSetup(link.state,s,false)
  assert.deepEqual(power,{startupCdb:-4000,standby:20,detect:true,softclip:true,standbyMode:0,wakeOnLine:false})
  assert.ok(await link.configure({third:true,moduleCode:1}))
  assert.equal(link.state.identity.outputs,2)
  assert.match(devicePanel(mod,link),/name="ch3"/)
  assert.doesNotMatch(devicePanel(mod,link),/name="ch2"/)
  assert.throws(()=>projectSetup(link.state,{...s,native:1,channels:1},true),/exact stock/)
  assert.equal(d.writes[0][10],4)
})

test('CH3 enable is refused on hardware 0x90 and inconsistent amplifier layouts',async t=>{
  for (const kind of ['restricted','inconsistent','unknown']) {
    const d=new SystemBoard(),link=session(t),{identity:id,configuration:c}=d.data
    id[5]=2;id[14]=c[13]=0
    if (kind==='restricted') id[1]=c[12]=0x90
    else id[13]=c[10]=kind==='inconsistent'?3:31
    assert.ok(await link.connect(new HID(d)))
    await assert.rejects(link.configure({third:true}),/CH3|amplifier/)
    assert.equal(d.writes.length,0)
  }
})

test('project settings preview OEM and CH3 without guessing a stock module or sending a command',async t=>{
  const d=new SystemBoard(),link=session(t)
  assert.ok(await link.connect(new HID(d)))
  const mod=createProject().modules[0]
  assert.deepEqual(projectSetup(link.state,mod.system,true),{moduleCode:9,third:false,stereo:false})
  const s={...mod.system,oem:true,stereo:true,channels:3}
  assert.deepEqual(projectSetup(link.state,s,true),{moduleCode:1,third:true,stereo:true})
  assert.match(deviceSummary(link,mod),/data-section="hardware"/)
  mod.system.serial='OTHER'
  assert.doesNotMatch(devicePanel(mod,link),/data-act="usb-setup"/)
  assert.doesNotMatch(deviceSummary(link,mod),/data-act="usb-setup"/)
  assert.equal(d.writes.length,0)
})

test('failed 66 verification, missing echo and removal never retry, roll back or publish a partial result',async t=>{
  for (const cause of ['timeout','unplug','echo','module','count','serial','metadata','threshold','power','hardware']) {
    const d=new SystemBoard(),link=session(t,50),hid=new HID(d)
    assert.ok(await link.connect(hid))
    d.configure=p=>{
      if (cause==='timeout') { d.reply(d.data.status); return }
      if (cause==='unplug') return hid.unplug(d)
      const {identity:id,configuration:c,serial}=d.data
      if (cause==='echo') d.reply(c)
      SystemBoard.prototype.configure.call(d,p)
      if (cause==='module') c[11]=5
      if (cause==='count') id[5]=1
      if (cause==='serial') serial[2]++
      if (cause==='metadata') c[16]++
      if (cause==='threshold') c[20]++
      if (cause==='power') c[61]++
      if (cause==='hardware') c[12]++
    }
    await assert.rejects(link.configure({third:false}),/unverified/)
    d.reply(d.data.configuration)
    assert.equal(d.writes.length,1)
    assert.ok(link.closed && !link.state && !d.opened)
    await assert.rejects(link.configure({third:true}),/Reconnect/)
  }
})

class BankBoard extends SystemBoard {
  memory=new Uint8Array(0x2000)
  mixer=new Uint8Array(36)
  operations=[]
  constructor() {
    super()
    for (let pi=0;pi<3;pi++) {
      this.memory.set(commonEQBytes({filters:[]}),0xb00+pi*256)
      for (let n=0;n<3;n++) {
        const address=0xe00+pi*0x600+n*512
        this.memory.set(coefficientBytes({filters:[]},15),address+4)
        this.memory.fill(0x5a,address+304,address+512)
      }
    }
  }
  async sendReport(id,p) {
    if (![0x64,0x65,0x67,8].includes(p[0]) || p[0]===0x65 && (p[3]===1 || p[1]===0x42)) return super.sendReport(id,p)
    const r=new Uint8Array(64),at=p[2]+256*p[3]
    if (p[0]===0x65) {
      assert.equal(p[1],32)
      if (this.dataBytes) this.operations.push('read '+at)
      r.set([0x65,32,...this.memory.slice(at,at+32)])
      if (this.corrupt && this.dataBytes) r[2]^=1
    } else if (p[0]===0x67) {
      if (p[1]) {
        this.operations.push('mixer')
        this.mixer.set(p.slice(2,38))
      }
      r.set([0x67,this.mixer[0],...this.mixer])
    } else if (p[0]===8 || p[1]===3) {
      assert.equal(p[1],p[0]===8?2:3)
      this.operations.push(p[0]===8?'reload channels':'reload EQ')
      r.set([p[0],p[0]===8?1:0x55])
    } else {
      switch (p[1]) {
        case 0:
          this.address=at
          this.dataBytes=[]
          this.operations.push('begin '+at)
          break
        case 1:
          assert.equal(p[2],32)
          this.dataBytes.push(...p.slice(3,35))
          break
        case 2:
          assert.equal(this.dataBytes.length,128)
          assert.equal(p[2],0)
          this.operations.push('commit')
          this.memory.set(this.dataBytes,this.address)
          break
        default: assert.fail('Unexpected EEPROM action')
      }
      r.set([0x64,Number(p[1]===1 && this.dataBytes.length===128),this.address,this.address>>8])
    }
    this.reply(r)
  }
}

async function pairedBoard(t,d=new BankBoard()) {
  const link=session(t),p=createProject({outputs:3})
  assert.ok(await link.connect(new HID(d),undefined,{banks:true}),link.error)
  newFromDevice(p,0,link.state)
  const compare=comparisons(p.modules[0],{...link.state,serial:''})
  const rows=()=>compare(p.modules[0],link.state,p)
  link.changed=kind=>{ if (kind==='snapshot') rows() }
  const pending=()=>Object.fromEntries(pendingRows(rows()).map(r=>[r.key,'write']))
  const send=(choices=pending())=>transferSelection(link,p,0,structuredClone(link.state),choices,[])
  rows()
  return {d,link,p,rows,pending,send}
}

test('one Apply packs all three preset controls, link role, DAC and thresholds without a preset reload',async t=>{
  const d=new BankBoard(),s=d.data.status
  s[6]=0x82
  s[9]=0xe9
  s[10]=0x2a
  s.set([0x11,0xb2,0x43],12)
  new DataView(s.buffer).setInt16(17,-123,true)
  s[23]=0xff
  s[27]=0xa1
  const {p,link,rows,pending,send}=await pairedBoard(t,d)
  const [a,b,c]=p.presets.map(pr=>pr.banks[0]),sys=p.modules[0].system
  assert.deepEqual([sys.linkRole,sys.dacFilter,sys.dacSound,sys.dacNoise,sys.detectOn,sys.detectOff],[0,2,1,1,1,0])
  assert.deepEqual([b.volumeOffset,b.lockVolume,b.lockSource,b.adcDigitalOut,c.adcDigitalOut],[-1.23,true,true,false,true])
  Object.assign(sys,{linkRole:1,dacFilter:4,dacSound:2,dacNoise:7,detectOn:2,detectOff:3})
  Object.assign(a,{lockSource:true,volumeOffset:.11})
  Object.assign(b,{input:'Optical',volumeOffset:1.23,lockVolume:false,adcDigitalOut:true})
  b.paths[0].bypass=true
  Object.assign(c,{volumeOffset:-1.24,adcDigitalOut:false})
  assert.equal(Object.keys(pending()).length,15)
  await send()
  assert.deepEqual(d.operations,[])
  assert.equal(d.writes.length,1)
  const [q]=d.writes
  assert.deepEqual([...q.slice(9,21)],[0xed,0xf4,2,0x91,0xc6,3,11,0,123,0,132,255])
  assert.deepEqual([...q.slice(23,28)],[4,0,0,0,0xae])
  assert.ok(q.slice(28).every(v=>v===0))
  assert.deepEqual(d.sent.slice(-3),['control','detector','status'])
  assert.deepEqual([link.state.status.volume,link.state.status.mute,link.state.status.preset],[-40,true,1])
  assert.ok(rows().every(r=>r.kind==='equal'))
  assert.deepEqual(pending(),{})
})

test('sync mixes directions within a preset and preserves other DAC and detector fields from fresh status',async t=>{
  const {p,d,link,send,rows}=await pairedBoard(t)
  const sys=p.modules[0].system,b=p.presets[2].banks[0]
  Object.assign(sys,{dacNoise:4,detectOff:2})
  b.lockVolume=true
  const s=d.data.status
  s[9]|=4
  s[10]=0x0b
  s[14]|=0x40
  s[27]=0xd3
  new DataView(s.buffer).setInt16(19,-252,true)
  d.reply(s)
  assert.equal(rows().find(r=>r.key==='offset3').kind,'device')
  const {next}=await send({dacNoise:'write',detectOff:'write',lockVolume3:'write',offset3:'read',adcDigitalOut3:'read',
    linkRole:'read',dacFilter:'read',dacSound:'read',detectOn:'read'})
  const m=readProject(JSON.stringify(next)).modules[0].system
  assert.deepEqual([m.linkRole,m.dacFilter,m.dacSound,m.dacNoise,m.detectOn,m.detectOff],[1,3,1,4,3,2])
  assert.equal(next.presets[2].banks[0].volumeOffset,-2.52)
  assert.equal(next.presets[2].banks[0].adcDigitalOut,true)
  assert.deepEqual(next.presets.slice(0,2),p.presets.slice(0,2))
  assert.deepEqual(next.modules[1],p.modules[1])
  assert.deepEqual([s[10],s[14],s[27]],[0x8b,0x61,0xdb])
  assert.ok(compareSettings(next.modules[0],link.state,{},next).every(r=>r.kind==='equal'))
  assert.equal(await link.apply({detectOff:2}),false)
  await link.apply({dacFilter:1,detectOn:3})
  assert.equal(s[10],0x89)
  assert.ok(d.writes[1].slice(23).every(v=>v===0))
})

test('preflight checks each selector, offset and flag independently and refuses reserved DAC codes',async t=>{
  const d=new ControlBoard(),link=session(t),s=d.data.status
  assert.ok(await link.connect(new HID(d)))
  const before=link.state.status
  s[10]=0x18
  s[13]|=0x80
  s[15]=42
  s[27]=3
  for (const patch of [{dacSound:1},{lockSource2:true},{offset1:10},{detectOn:1}])
    await assert.rejects(link.apply(patch,before),/changed on the device/)
  for (const patch of [{dacSound:3},{dacFilter:5},{dacNoise:8},{linkRole:2},{detectOff:4},{offset3:32768}])
    await assert.rejects(link.apply(patch))
  assert.equal(d.writes.length,0)
  await link.apply({dacFilter:4,detectOff:1},before)
  assert.deepEqual([s[10],s[13],s[15],s[27]],[0x1c,0x81,42,7])
})

test('a detector RAM echo cannot hide an EEPROM mismatch',async t=>{
  const d=new ControlBoard(),link=session(t)
  assert.ok(await link.connect(new HID(d)))
  d.control=p=>{ ControlBoard.prototype.control.call(d,p); d.detector=0 }
  await assert.rejects(link.apply({detectOn:2}),/Write unverified.*EEPROM/)
  assert.equal(d.writes.length,1)
  assert.ok(link.closed)
})

test('Common EQ verifies both halves, refuses stale data and leaves an inactive preset inactive',async t=>{
  const {p,link,d,pending,send}=await pairedBoard(t)
  const path=p.presets[1].banks[0].paths[0]
  path.filters=[newFilter('PK',1000,-37,60)]
  assert.deepEqual(pending(),{p2c0s1:'write'})
  await assert.rejects(link.writeBanks({p2c0:commonEQBytes(path)},link.state.banks,'OTHER'),/serial/)
  d.memory[0xc00+201]^=1
  await assert.rejects(send(),/changed on the device/)
  assert.deepEqual(d.operations,[])
  assert.deepEqual(pending(),{})
  d.memory[0xc00+201]^=1
  assert.ok(await link.refresh(true))
  await send()
  assert.deepEqual(d.operations,[
    'begin 3072','commit','read 3072','read 3104','read 3136','read 3168',
    'begin 3200','commit','read 3200','read 3232','read 3264','read 3296',
  ])
  assert.deepEqual(d.memory.slice(0xc00,0xd00),commonEQBytes(path))
  assert.equal(link.state.status.preset,1)
  assert.equal(link.unverified,false)
  assert.deepEqual(pending(),{})
})

test('Common EQ stops on the first readback mismatch without retrying',async t=>{
  const {d,link,p,send}=await pairedBoard(t)
  d.corrupt=true
  p.presets[2].banks[0].paths[0].filters=[newFilter('PK',1000,-2)]
  await assert.rejects(send(),/unverified.*EEPROM readback/)
  assert.deepEqual(d.operations,['begin 3328','commit','read 3328'])
  assert.ok(link.closed && link.unverified)
})

test('Level, polarity, delay, EQ active and filter gestures share a verified apply',async t=>{
  const {p,link,d,pending,send,rows}=await pairedBoard(t)
  assert.ok(rows().every(r=>r.kind==='equal'))
  const {paths}=p.presets[0].banks[0]
  paths[0].bypass=false
  paths[0].filters=[newFilter('LS',125.25,-3.3,1)]
  paths[2].filters=[newFilter('HP',800),{...newFilter('PK',1500,2),slot:15}]
  Object.assign(paths[2],{trim:-5,inverted:true,delay:1.027})
  assert.deepEqual(Object.keys(pending()),['eq1','p1c0s1','p1c2delay','p1c2s1','p1c2s15'])
  const original=d.memory.slice()
  await send()
  assert.deepEqual(d.operations.filter(op=>op.startsWith('reload')),['reload channels'])
  assert.equal(d.data.status[12],17)
  assert.equal(d.data.status[13],1)
  assert.equal(d.data.status[23],0)
  assert.equal(new DataView(d.memory.buffer).getUint16(0x1000,true),96)
  assert.deepEqual(d.memory.slice(0x1004,0x1004+300),coefficientBytes(paths[2],15))
  assert.deepEqual(d.memory.slice(0x1000+304),original.slice(0x1000+304))
  assert.deepEqual(d.memory.slice(0xc00,0x1000),original.slice(0xc00,0x1000))
  assert.ok(rows().every(r=>r.kind==='equal'))
  const other=createProject({outputs:3})
  newFromDevice(other,0,link.state)
  const read=other.presets[0].banks[0].paths
  assert.equal(read[0].filters[0].type,'LS')
  assert.equal(read[2].filters[0].type,'BQ')
  assert.equal(read[2].trim,0)
  assert.equal(read[2].inverted,false)
  assert.deepEqual(coefficientBytes(read[2],15),coefficientBytes(paths[2],15))
  assert.equal(read[2].delay,96*1000/93750)
  readProject(JSON.stringify(other))
})

test('Common EQ uses its own reload when the only channel edits are in another preset',async t=>{
  const {p,d,send}=await pairedBoard(t)
  p.presets[0].banks[0].paths[0].filters=[newFilter('PK',1000,-2)]
  p.presets[1].banks[0].paths[1].delay=1
  await send()
  assert.deepEqual(d.operations.filter(op=>op.startsWith('reload')),['reload EQ'])
})

test('Mixed EQ directions preserve untouched rows, linked project parameters and other speakers',async t=>{
  const {p,link,d,send,rows}=await pairedBoard(t)
  const preset=p.presets[0],a=preset.banks[0].paths[0],b=preset.banks[1].paths[0]
  a.filters=[newFilter('PK',842.416,3.45678,1.12345)]
  b.filters=structuredClone(a.filters).map(f=>({...newFilter(),frequency:f.frequency}))
  preset.links.push({field:'frequency',ids:[a.filters[0].id,b.filters[0].id]})
  await send()
  rows()
  const original=structuredClone(p)
  const foreign={filters:[...a.filters,{...newFilter('HS',8000,2,1.2),slot:4}]}
  d.memory.set(commonEQBytes(foreign),0xb00)
  a.filters.push({...newFilter('LS',500,4,0.8),slot:8})
  assert.ok(await link.refresh(true))
  assert.equal(rows().find(r=>r.key==='p1c0s4').kind,'device')
  const {next}=await send({p1c0s4:'read',p1c0s8:'write'})
  const result=next.presets[0].banks[0].paths[0]
  assert.deepEqual(result.filters[0],{...original.presets[0].banks[0].paths[0].filters[0],slot:1})
  assert.deepEqual(next.presets[0].links,preset.links)
  assert.deepEqual(next.presets[0].banks[1],original.presets[0].banks[1])
  assert.deepEqual(commonEQBytes(result),d.memory.slice(0xb00,0xc00))
  assert.equal(result.filters[1].type,'HS')
  assert.equal(a.filters.length,2)
})

test('Importing a changed fixed row detaches its split and keeps the remaining LR4 stage',async t=>{
  const {p,link,d,send,rows}=await pairedBoard(t)
  applyCrossover(p,0,[0,1],newCrossover([800,2000]))
  await send()
  rows()
  const offset=0xe00+4+14*20
  d.memory.set(coefficientBytes({filters:[]},1),offset)
  assert.ok(await link.refresh(true))
  const {next,warnings}=await send({p1c1s15:'read'})
  assert.match(warnings.join(' '),/manual filters/)
  const [a,b]=next.presets[0].banks
  assert.ok(!a.xo && b.xo)
  for (const [i,path] of a.paths.entries()) if (i)
    assert.deepEqual(coefficientBytes(path,15),link.state.banks['p1c'+i].slice(4,304))
})

test('Limiter writes change selected physical words only, and protect fresh changes',async t=>{
  const {p,d,link,send}=await pairedBoard(t)
  const l=p.modules[0].system.limiters[1]
  l.attack=.97
  l.ohms=8
  const expected=d.data.configuration.slice(20,62)
  new DataView(expected.buffer).setInt32(16,coefficientWord(.97),true)
  expected[37]=80
  await send()
  assert.deepEqual(d.data.configuration.slice(20,62),expected)
  l.threshold=3
  d.data.configuration[24]^=1
  await assert.rejects(send(),/Limiter changed/)
  assert.equal(d.writes.length,1)
  assert.ok(!link.closed)
})

test('Mixer, global digital route and preset inputs keep untouched bytes and control flags',async t=>{
  const d=new BankBoard()
  d.data.configuration[11]=1
  d.data.configuration[14]|=128
  d.data.status[12]=0xb5
  d.data.status[13]=0x84
  d.data.status[14]=0x24
  d.mixer[17]=1
  const {p,send,rows,link}=await pairedBoard(t,d)
  const b=p.presets[1].banks[0]
  for (const pr of p.presets) pr.banks[0].source='User mixer'
  b.input='Bluetooth'
  b.mix[2]=[-.1,.4]
  await send()
  assert.equal(d.data.status[11],3)
  assert.deepEqual([...d.data.status.slice(12,15)],[0xb5,0x87,0x24])
  assert.equal(d.mixer[17],1)
  assert.deepEqual([...d.mixer.slice(20,24)],[230,255,102,0])
  assert.ok(rows().every(r=>r.kind==='equal'))
  const other=createProject({outputs:3})
  newFromDevice(other,0,link.state)
  assert.deepEqual(other.presets[1].banks[0].mix[2],[-26/256,102/256])
  assert.equal(other.presets[2].banks[0].source,'User mixer')
})

test('Opening the stereo gate reloads the stored weights before restoring a cached mixer route',async t=>{
  const d=new BankBoard()
  d.data.status[11]=3
  d.mixer[1]=1
  const {p,send,link}=await pairedBoard(t,d)
  Object.assign(p.modules[0].system,{oem:true,stereo:true})
  const original=d.mixer.slice()
  await send({oem:'write',stereo:'write'})
  assert.deepEqual(d.writes.map(packet=>[packet[0],packet[11]]),[[5,4],[0x66,1],[5,3]])
  assert.deepEqual(d.operations,['mixer'])
  assert.deepEqual(d.mixer,original)
  assert.equal(link.state.status.route,3)
})

test('A bypassed common filter retains its editor settings. Inexact active metadata falls back to DSP words',async t=>{
  const {p,link,send}=await pairedBoard(t)
  const path=p.presets[2].banks[0].paths[0]
  path.filters=[{...newFilter('LS',95,-4.5,.75),enabled:false},newFilter('PK',1502.25,-37,60)]
  await send()
  const next=createProject({outputs:3})
  newFromDevice(next,0,link.state)
  const imported=next.presets[2].banks[0].paths[0]
  assert.equal(imported.filters[0].enabled,false)
  assert.equal(imported.filters[0].type,'LS')
  assert.equal(imported.filters[0].gain,-4.5)
  assert.equal(imported.filters[1].type,'BQ')
  assert.deepEqual(coefficientBytes(imported,9),coefficientBytes(path,9))
  assert.ok(compareSettings(next.modules[0],link.state,{},next).every(r=>r.kind==='equal'))
})

test('An xx1 routes its second path to CH3 for both import and write',async t=>{
  const d=new BankBoard()
  d.data.identity[13]=d.data.configuration[10]=4
  d.data.identity[5]=2
  d.data.configuration[11]=7
  const {p,link,send}=await pairedBoard(t,d)
  const path=p.presets[2].banks[0].paths[2]
  Object.assign(path,{trim:-3,inverted:true,delay:1})
  await send()
  assert.equal(link.state.banks.p3c2,undefined)
  assert.equal(d.operations[0],'begin '+0x1e00)
  assert.deepEqual(d.memory.slice(0x1e04,0x1e04+300),coefficientBytes(path,15))
  const next=createProject()
  newFromDevice(next,0,link.state)
  const imported=next.presets[2].banks[0].paths[2]
  assert.ok(imported.inverted && Math.abs(imported.trim+3)<1e-5)
  assert.equal(imported.delay,94*1000/93750)
  assert.deepEqual(coefficientBytes(imported,15),coefficientBytes(path,15))
})

test('An external filter edit between compare and import cancels the transfer before any write',async t=>{
  const {d,link,p,send}=await pairedBoard(t)
  const original=structuredClone(p)
  d.memory.set(coefficientBytes({filters:[newFilter('PK',250,-3)]},1),0xe04)
  await link.refresh(true)
  d.memory[0xe04]^=1
  p.modules[0].system.standby=20
  await assert.rejects(send({p1c1s1:'read',standby:'write'}),/changed on the device/)
  assert.deepEqual(p.presets,original.presets)
  assert.deepEqual(d.writes,[])
})

test('Initial differences and uncommitted previews cannot establish a quick-write baseline',async t=>{
  const d=new BankBoard(),link=session(t),p=createProject({outputs:3})
  await link.connect(new HID(d),undefined,{banks:true})
  const compare=comparisons(p.modules[0],{...link.state,serial:''})
  const rows=()=>compare(p.modules[0],link.state,p)
  assert.deepEqual(pendingRows(rows()),[])
  const preview=structuredClone(p)
  preview.modules[0].system.standby=15
  compare(preview.modules[0],link.state,preview,false)
  p.modules[0].system.standby=17
  p.presets[0].banks[0].paths[1].delay=2
  assert.deepEqual(pendingRows(rows()).map(r=>r.key),['p1c1delay'])
  assert.deepEqual(d.writes,[])
  assert.deepEqual(d.operations,[])
})

test('Amplifier and bridge settings require individual selection and verify both control blocks',async t=>{
  const {d,p,link,send,pending,rows}=await pairedBoard(t)
  const original=d.data.configuration.slice(20,62)
  Object.assign(p.modules[0].system,{amp:6,bridged:true})
  assert.deepEqual(pending(),{})
  await send({amp:'write',bridged:'write'})
  assert.equal(link.state.identity.amp,6)
  assert.equal(link.state.status.bridged,true)
  assert.deepEqual(d.data.configuration.slice(20,62),original)
  assert.ok(rows().every(r=>r.kind==='equal'))
})

test('limiter sync compares device words without changing the project coefficients',async t=>{
  const link=session(t),p=createProject({outputs:3}),m=p.modules[0]
  assert.ok(await link.connect(new HID(new SystemBoard())))
  newFromDevice(p,0,link.state)
  const l=m.system.limiters[0],original=l.attack
  const kind=()=>compareSettings(m,link.state).find(r=>r.key==='limiter1').kind
  l.attack=original+2**-26
  assert.equal(kind(),'equal')
  assert.equal(l.attack,original+2**-26)
  l.attack=original+2**-24
  assert.equal(kind(),'different')
  assert.equal(link.state.config.outputs[0].attack,original)
})

test('three-way system comparison uses quantised values and keeps unsolicited playback out of the project',async t=>{
  const d=new SystemBoard(),link=session(t),p=createProject({outputs:3}),m=p.modules[0]
  assert.ok(await link.connect(new HID(d)))
  const state=link.state
  m.system.startup=-40.004
  const compare=comparisons(m,{...state,serial:''})
  const row=key=>compare(m,state).find(r=>r.key===key)
  assert.equal(row('startupCdb').kind,'equal')
  assert.equal(row('standby').kind,'different')
  assert.equal(row('fanEnabled').kind,'unset')
  m.system.standby=15
  assert.equal(row('standby').kind,'equal')
  m.system.standby=16
  assert.equal(row('standby').kind,'project')
  d.data.status[8]=17
  d.data.status[2]=2
  d.reply(d.data.status)
  assert.equal(row('standby').kind,'conflict')
  assert.equal(row('standby').old,15)
  m.system.standby=15
  assert.equal(row('standby').kind,'device')
  assert.equal(m.system.startup,-40.004)
  assert.ok(!compare(m,state).some(r=>['mute','preset','input','volumeCdb'].includes(r.key)))
  assert.equal(d.writes.length,0)
})

test('sync stages mixed directions without a write, preserves other modules and verifies each group',async t=>{
  const d=new SystemBoard(),link=session(t),p=createProject()
  assert.ok(await link.connect(new HID(d)))
  const state=link.state
  p.modules[0].system.stereo=true
  const plan=syncPlan(p,0,state,{outputs:'read',detect:'read',stereo:'write',standby:'write'})
  assert.equal(d.writes.length,0)
  assert.deepEqual(plan.hardware,{stereo:true})
  assert.deepEqual(plan.power,{standby:20})
  assert.deepEqual(plan.next.modules[1],p.modules[1])
  assert.equal(plan.next.modules[0].system.channels,3)
  assert.ok(plan.next.presets.every(pr=>pr.banks[0].paths.length===4))
  assert.equal(p.modules[0].system.channels,2)
  const sent=[]
  assert.equal(plan.writeCount,2)
  await driverFor(p.modules[0].profile).settings.write(link,plan,state,state.serial,sent)
  assert.match(sent[0],/Control settings verified/)
  assert.match(sent[1],/Hardware readback matched/)
  const rows=compareSettings(plan.next.modules[0],link.state)
  for (const key of ['stereo','outputs','detect','standby']) assert.equal(rows.find(r=>r.key===key).kind,'equal')
  assert.equal(link.state.config.moduleCode,9)
  assert.equal(d.writes.length,2)
})

test('sync stops before hardware when the independent power readback disagrees',async t=>{
  const d=new SystemBoard(),link=session(t),p=createProject(),m=p.modules[0]
  assert.ok(await link.connect(new HID(d)))
  m.system.stereo=true
  const state=structuredClone(link.state),sent=[]
  const plan=syncPlan(p,0,state,{stereo:'write',standby:'write'})
  d.control=packet=>{
    const echo=d.data.status.slice()
    echo[8]=packet[8]
    d.reply(echo)
  }
  await assert.rejects(driverFor(m.profile).settings.write(link,plan,state,state.serial,sent),/differ/)
  assert.deepEqual(sent,[])
  assert.deepEqual(d.writes.map(packet=>packet[0]),[5])
  assert.ok(link.unverified)
})

test('xx1 keeps physical output 3 distinct from the second output on an xx2',async t=>{
  const d=new SystemBoard(),link=session(t),{identity:id,configuration:c}=d.data
  id[5]=2;id[13]=c[10]=4;c[11]=7
  assert.ok(await link.connect(new HID(d)))
  const p=createProject(),state=link.state
  assert.equal(deviceValues(state).outputs,'13')
  assert.throws(()=>syncPlan(p,0,state,{outputs:'write'}),/Incompatible/)
  newFromDevice(p,0,state)
  const {system:s}=p.modules[0]
  assert.deepEqual([s.serial,s.native,s.channels],['TEST-ONLY-123',1,2])
  assert.equal(projectSetup(state,s,true).third,true)
  assert.ok(compareSettings(p.modules[0],state).every(r=>r.kind==='equal'))
  assert.equal(d.writes.length,0)
})

test('import, save, reload and serial reconnect keep the correct speaker, three outputs and limiter words',async t=>{
  const d=new BankBoard(),link=session(t),p=createProject()
  assert.ok(await link.connect(new HID(d)))
  const m=p.modules[1],state=link.state
  m.system.serial=state.serial
  const rows=compareSettings(m,state)
  const choices=Object.fromEntries(rows.filter(r=>r.canRead).map(r=>[r.key,'read']))
  const plan=syncPlan(p,1,state,choices)
  assert.deepEqual(plan.hardware,{})
  assert.deepEqual(plan.power,{})
  assert.deepEqual(plan.next.modules[0],p.modules[0])
  const s=plan.next.modules[1].system
  assert.deepEqual([s.native,s.channels,s.amp,s.bridged],[3,3,5,false])
  assert.deepEqual(s.limiters,state.config.outputs)
  assert.ok(plan.next.presets.every(pr=>pr.banks[1].paths.length===4))
  assert.ok(rows.filter(r=>r.group==='profile').every(r=>!r.canWrite))
  assert.throws(()=>syncPlan(p,1,state,{limiter1:'write'}),/amplifier/)
  const data=new Map(),storage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)}
  const view={module:m.id,pi:1,ci:3,page:'system',connections:[{id:m.id,serial:s.serial}]}
  storeProject(storage,'My pair',plan.next)
  rememberTab(storage,{name:'My pair'},plan.next,view)
  await link.close()
  const restored=restoredTab(storage,storage)
  assert.deepEqual(restored.view,view)
  assert.equal(restored.target.name,'My pair')
  assert.deepEqual(restored.project,plan.next)
  const hid=new HID(d)
  hid.getDevices=async()=>[d]
  hid.requestDevice=()=>assert.fail('Reload must not show a chooser')
  const [[right,fresh]]=await resumeDevices(hid,restored.project,restored.view.connections,()=>session(t))
  assert.equal(right.id,m.id)
  assert.ok(compareSettings(right,fresh.state).every(r=>r.kind==='equal'))
  assert.equal(d.writes.length,0)
})

test('reload restores only the still-connected speaker when both boards remain on USB',async t=>{
  const p=createProject(),left=new BankBoard(),right=new BankBoard(),hid=new HID()
  p.modules[0].system.serial='TEST-ONLY-123'
  p.modules[1].system.serial='TEST-ONLY-456'
  right.data.serial.set(text(p.modules[1].system.serial),2)
  hid.getDevices=async()=>[left,right]
  hid.requestDevice=()=>assert.fail('Reload must not show a chooser')
  for (const [i,keep,skip] of [[1,right,left],[0,left,right]]) {
    const m=p.modules[i],refs=[{id:m.id,serial:m.system.serial}]
    const pairs=await resumeDevices(hid,p,refs,()=>session(t))
    assert.equal(pairs.length,1)
    const [[mod,link]]=pairs
    assert.equal(mod,m)
    assert.equal(link.device,keep)
    assert.equal(link.state.serial,m.system.serial)
    assert.ok(keep.opened && !skip.opened)
    await link.close()
  }
})

test('reconnect rejects a swapped board, ambiguous serials and incompatible interfaces',async t=>{
  const p=createProject(),refs=p.modules.map((m,i)=>{
    m.system.serial=i?'OTHER':'TEST-ONLY-123'
    return {id:m.id,serial:m.system.serial}
  })
  const a=new BankBoard(),b=new BankBoard(),other=new Board()
  other.collections=[descriptor(32)]
  const resume=async(devices,ids)=>{
    const hid=new HID()
    hid.getDevices=async()=>devices
    return resumeDevices(hid,p,ids,()=>session(t))
  }
  assert.deepEqual(await resume([a,other],refs.slice(1)),[])
  assert.equal(a.opened,false)
  assert.equal(other.sent.length,0)
  assert.deepEqual(await resume([a,b],refs.slice(0,1)),[])
  assert.deepEqual(await resume([a,b],refs),[])
  assert.ok(!a.opened && !b.opened)
  b.data.serial.fill(0,2)
  b.data.serial.set(text('OTHER'),2)
  const pairs=await resume([b,a],refs)
  assert.deepEqual(pairs.map(([m,link])=>[m.id,link.state.serial]),
    [[refs[1].id,'OTHER'],[refs[0].id,'TEST-ONLY-123']])
  assert.deepEqual(await resume([a,b],[]),[])
})

test('a stock xx3 can correct an extended xx2 without a channel change or a hardware write',async t=>{
  const d=new SystemBoard(),link=session(t),p=createProject({outputs:3})
  assert.ok(await link.connect(new HID(d)))
  newFromDevice(p,0,link.state)
  const m=p.modules[0]
  m.system.native=2
  const diff=compareSettings(m,link.state).filter(r=>r.canRead)
  assert.deepEqual(diff.map(r=>r.key),['native'])
  assert.equal(diff[0].canWrite,false)
  const plan=syncPlan(p,0,link.state,{native:'read'})
  assert.equal(plan.next.modules[0].system.native,3)
  assert.deepEqual(plan.next.presets,p.presets)
  assert.equal(d.writes.length,0)
})

test('full refresh follows CH3 on the same FA503, while a changed layout still blocks a pending write',async t=>{
  const d=new SystemBoard(),link=session(t),p=createProject({outputs:3})
  const third=enabled=>{
    d.data.identity[5]=enabled?3:2
    d.data.identity[14]=d.data.configuration[13]=Number(enabled)
  }
  assert.ok(await link.connect(new HID(d)))
  newFromDevice(p,0,link.state)
  third(false)
  assert.ok(await link.refresh(true))
  const two=syncPlan(p,0,link.state,{outputs:'read'}).next
  assert.equal(two.modules[0].system.channels,2)
  third(true)
  assert.ok(await link.refresh(true))
  const three=syncPlan(two,0,link.state,{outputs:'read'}).next
  assert.deepEqual(three.modules[0],p.modules[0])
  third(false)
  await assert.rejects(link.configure({stereo:true}),/identity/)
  assert.equal(d.writes.length,0)
})

test('limiter comparison notices a one-word change, preserves other banks and flags a conflict',async t=>{
  const d=new SystemBoard(),link=session(t),p=createProject({outputs:3})
  assert.ok(await link.connect(new HID(d)))
  newFromDevice(p,0,link.state)
  const m=p.modules[0],compare=comparisons(m,{...link.state,serial:''})
  const row=()=>compare(m,link.state).find(r=>r.key==='limiter2')
  assert.equal(row().kind,'equal')
  m.system.limiters[1].threshold=2.67
  assert.equal(row().kind,'equal')
  d.data.configuration[24]++
  assert.ok(await link.refresh(true))
  assert.equal(row().kind,'device')
  m.system.limiters[1].watts=75
  assert.equal(row().kind,'conflict')
  m.system.limiters[0].ohms=8
  const {next}=syncPlan(p,0,link.state,{limiter2:'read'})
  assert.equal(next.modules[0].system.limiters[0].ohms,8)
  assert.deepEqual(next.modules[0].system.limiters[1],link.state.config.outputs[1])
  assert.equal(d.writes.length,0)
})

test('Volume and mute stay on the device while project edits are pending and applied',async t=>{
  const d=new BankBoard()
  d.data.status[6]=0x82
  const {p,rows,link,send,pending}=await pairedBoard(t,d)
  assert.ok(!('mute' in p.modules[0].system) && !('master' in p.modules[0].system))
  assert.ok(!rows().some(r=>r.key==='mute' || r.key==='volumeCdb'))
  Object.assign(p.modules[0].system,{last:true,standby:16})
  const bank=p.presets[0].banks[0]
  bank.input='Bluetooth'
  bank.paths[0].bypass=false
  bank.paths[0].filters=[newFilter('PK',1000,-2)]
  Object.assign(bank.paths[1],{trim:-2,delay:2})
  d.data.status[8]=18
  d.reply(d.data.status)
  assert.equal(rows().find(r=>r.key==='standby').kind,'conflict')
  const expected=d.data.status.slice()
  expected[6]=2
  await link.apply({mute:false},link.state.status,p.modules[0].system.serial)
  assert.deepEqual(d.operations,[])
  assert.equal(d.writes.length,1)
  assert.deepEqual(d.data.status,expected)
  await link.apply({volumeCdb:-4150},link.state.status,p.modules[0].system.serial)
  assert.equal(link.state.status.volume,-41.5)
  assert.deepEqual(Object.keys(pending()),['startupCdb','input1','eq1','p1c0s1','p1c1delay','p1c1s1'])
  d.data.status[6]=0x81
  d.reply(d.data.status)
  await send()
  assert.deepEqual(d.operations.filter(op=>op.startsWith('reload')),['reload channels'])
  assert.equal(d.data.status[8],18)
  assert.equal(d.data.status[6],0x81)
  assert.equal(link.state.status.volume,-41.5)
  assert.equal(link.state.status.startup,null)
  assert.deepEqual(pending(),{})
})

test('one verified sync reports only the model and firmware, even when it writes multiple blocks',async t=>{
  const {p,send,d}=await pairedBoard(t)
  const events=[]
  globalThis.gtag=(...args)=>events.push(args)
  t.after(()=>{ delete globalThis.gtag })
  p.modules[0].system.standby=16
  const path=p.presets[0].banks[0].paths[1]
  path.filters=[newFilter('PK',1000,-2)]
  await send()
  assert.deepEqual(events,[['event','config_write',{module_model:'FA503',module_firmware:'DSP 1.51 · MCU build 50'}]])
  d.dataBytes=null
  d.corrupt=true
  path.filters[0].gain=-4
  await assert.rejects(send(),/unverified/)
  assert.equal(events.length,1)
})

test('read-only sessions and missing stock codes cannot produce a sync write',async t=>{
  const d=new SystemBoard(),link=session(t),p=createProject()
  d.data.configuration[11]=1
  assert.ok(await link.connect(new HID(d)))
  assert.throws(()=>syncPlan(p,0,link.state,{oem:'write'}),/exact stock/)
  p.modules[0].system.serial='other'
  assert.throws(()=>syncPlan(p,0,link.state,{standby:'write'}),/serial/)
  const old=session(t)
  assert.ok(await old.connect(new HID(new SystemBoard(early))))
  assert.ok(compareSettings(p.modules[1],old.state).every(r=>!r.canRead && !r.canWrite))
  assert.equal(d.writes.length,0)
})
