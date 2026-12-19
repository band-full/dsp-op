import fusion from '../profiles/fusion.mjs'
import { coefficientValue, coefficientWord, limiter, validLimiterBank } from './fusion.mjs'

// Stock PIC18 / ADAU1450. Offsets exclude the WebHID report ID.
// 06 02 reads status. Sending 05 replaces the entire ordinary control block.
function checkProduct(device) {
  if (/bootloader|diagnostic|USBi/i.test(device.productName??''))
    throw new Error('Start the stock FusionAmp firmware before connecting.')
}
const {models:modules,controlInputs:inputs}=fusion
const amps=fusion.limiter.amps
// The official 1.50 image contains LE16 words 1 and 5 at 0x0190.
const packages={1:[0],3:[33],4:[41,42,44],50:[5,51]}
const queries={
  identity:[6,1], status:[6,2], configuration:[6,3],
  serial:[0x65,32,0,1], product:[0x65,32,0x20,1], oem:[0x65,32,0x40,1],
  header:[0x65,32,0x80,1],
  detector:[0x65,0x42], // PIC EEPROM A0–BF, including the detector selectors at BC.
}

function check(ok,message) {
  if (!ok) throw new Error(message)
}

function request(name) {
  check(Object.hasOwn(queries,name),'Unsupported FusionAmp read.')
  const packet=new Uint8Array(fusion.usb.reportBytes)
  packet.set(queries[name])
  return {packet,reply:({identity:6,status:5,configuration:0x66})[name]??0x65}
}

function view(p,opcode) {
  check(p instanceof Uint8Array && p.length===fusion.usb.reportBytes && p[0]===opcode,'Invalid FusionAmp report.')
  return new DataView(p.buffer,p.byteOffset,p.byteLength)
}

function packageVersion(d,at,build) {
  const major=d.getUint16(at,true),minor=d.getUint16(at+2,true)
  if (major===0 && minor===0) return null
  check(major===1 && packages[build].includes(minor),
    `Unsupported DSP package ${major}.${minor} for PIC18 build ${build}.`)
  return minor===5?'1.50':`${major}.${minor}`
}

export function parseIdentity(p) {
  const d=view(p,6)
  check(p[2]!==99,'FusionAmp is in bootloader mode. Start the stock firmware first.')
  check((p[1]>=0x10 && p[1]<=0x16) || p[1]===0x90,'Unrecognised FusionAmp hardware.')
  check(p[2]===1 && Object.hasOwn(packages,p[3]),'This controller is not a supported PIC18 FusionAmp 1.x.')
  check(fusion.outputs.includes(p[5]) && p[12]===fusion.presets && p[13]<=31 && p[14]<=1,'Invalid channel or preset information.')
  return {hardware:p[1],build:p[3],outputs:p[5],amp:p[13],third:!!p[14],
    // Builds 1 and 3 do not populate bytes 15–18.
    firmware:p[3]>=4?packageVersion(d,15,p[3]):null}
}

function peak(n,muted=false) {
  if (muted || !n) n=1
  return n>=0x8000?null:20*Math.log10(n/fusion.meterReference)
}

export function parseStatus(p) {
  const d=view(p,5)
  const db=i=>d.getInt16(i,true)/100
  check(p[2]>=1 && p[2]<=fusion.presets,'Invalid preset number in status.')
  const input=i=>inputs[i]??`Unknown (${i})`
  const mute=!!(p[6]&128)
  return {
    preset:p[2],volume:db(3),applied:db(52),mute,muted:[1,2,4].map(bit=>!!(p[6]&bit)),
    input:input(p[1]),active:input(p[50]),signal:!!(p[51]&1),route:p[11]&7,
    detect:!!(p[9]&1),bridged:!!(p[9]&2),linkRole:(p[9]>>2)&1,wakeOnLine:!!(p[9]&8),softclip:!!(p[9]&16),
    dacFilter:p[10]&7,dacSound:(p[10]>>3)&3,dacNoise:p[10]>>5,
    detectOn:p[27]&3,detectOff:(p[27]>>2)&3,
    standbyMode:p[7],standby:p[8],
    startup:db(21)===-200?null:db(21),
    presets:[0,1,2].map(i=>({code:p[12+i]&15,input:input(p[12+i]&15),eq:!!(p[12+i]&16),
      lockVolume:!!(p[12+i]&32),adcDigitalOut:!!(p[12+i]&64),lockSource:!!(p[12+i]&128),offset:db(15+2*i)})),
    inputDb:peak(d.getUint16(46,true)),outputDb:peak(d.getUint16(48,true),mute),
    fan:p[54],temperatures:[p[55],p[56]],faults:p[57],warnings:p[58],
  }
}

export function parseConfiguration(p,id) {
  const d=view(p,0x66)
  check(p[10]===id.amp && p[12]===id.hardware && p[13]===Number(id.third) && p[11]<=31,
    'Hardware settings disagree with the device identity. Reconnect to read them again.')
  const word=i=>coefficientValue(d.getUint32(20+4*i,true))
  return {
    model:modules[p[11]]??`Module ${p[11]}`,amplifier:amps[p[10]]??`Amplifier ${p[10]}`,
    moduleCode:p[11],oem:p[11]===fusion.oemCode,fanEnabled:!!(p[14]&1),stereo:id.build===50?!!(p[14]&128):null,
    temperatureSetpoint:p[15],peakSetpoint:d.getUint16(16,true),
    outputs:[0,1,2].map(i=>({threshold:word(i),attack:word(i+3),release:word(i+6),
      ohms:p[56+i]/fusion.limiter.loadScale,watts:p[59+i]*fusion.limiter.powerStep})),
  }
}

function bytes(p) {
  view(p,0x65)
  if (p[1]&0x80) throw new Error('The board could not read its EEPROM. Reconnect once it has started.')
  check(p[1]===32,'Incomplete FusionAmp memory response.')
  return p.subarray(2,34)
}

function label(data) {
  // Labels contain the low byte of each UTF-16 code unit, padded with zeroes.
  if (data.every(v=>v===255)) return ''
  return String.fromCharCode(...data).split('\0')[0].replace(/[\x01-\x1f\x7f-\x9f]/g,'�').trim()
}

async function target(read,identity,previous) {
  const raw=await read('configuration')
  const config=parseConfiguration(raw,identity)
  const header=bytes(await read('header'))
  check(label(header.subarray(0,16))==='FusionAmp','Unrecognised DSP package header.')
  const version=packageVersion(new DataView(header.buffer,header.byteOffset,32),16,identity.build)
  check(!identity.firmware || !version || version===identity.firmware,'Conflicting DSP package versions.')
  identity.firmware??=version
  const serial=label(bytes(await read('serial')))
  const board={identity,config,serial,raw}
  if (previous) checkTarget(board,previous)
  return board
}

function checkTarget({identity,config,serial},previous) {
  check(Object.keys(identity).every(k=>identity[k]===previous.identity[k]) &&
    config.moduleCode===previous.config.moduleCode && config.stereo===previous.config.stereo && serial===previous.serial,
    'Device identity or output configuration changed. Reconnect and check the target.')
}

async function snapshot(read,previous) {
  const identity=parseIdentity(await read('identity'))
  const status=parseStatus(await read('status'))
  // An explicit reread can discover a changed CH3 flag on the same board.
  // Predict its count from the previous amplifier. Write preflight stays strict.
  const id=previous?.identity
  if (previous?.serial && id.firmware==='1.51' && identity.third!==id.third &&
      !hardwareProblem(previous,previous,{third:identity.third})) {
    previous={...previous,identity:{...id,third:identity.third,outputs:outputCount(id.amp,identity.third)}}
  }
  const {config,serial}=await target(read,identity,previous)
  const product=label(bytes(await read('product')))
  const oem=label(bytes(await read('oem')))
  return {identity,config,serial,status,product,oem}
}

async function verifyTarget(read,state) {
  const identity=parseIdentity(await read('identity'))
  return target(read,identity,state)
}

export function controlReason({identity:id,config,serial},reference='') {
  if (id.build!==50 || id.firmware!=='1.51') return 'Device controls require stock FusionAmp 1.51.'
  if (config.moduleCode<1 || config.moduleCode>=modules.length ||
    ![1,2].includes(id.outputs-Number(id.third))) return 'Unrecognised stock output layout.'
  if (reference && reference!==serial) return 'Check the project serial in Config before applying changes.'
  return ''
}

export function muteChannels(id,third=id.third) {
  // On an xx1 with ThirdChannel enabled the extra bank is CH3.
  return [1,...(id.outputs-Number(id.third)===2?[2]:[]),...(third?[3]:[])]
}

export function outputPatch(state,outputs) {
  const base=state.identity.outputs-Number(state.identity.third)
  if (base===1 && ['1','13'].includes(outputs) || base===2 && ['12','123'].includes(outputs))
    return {third:outputs.endsWith('3')}
}

export function deviceLimiter({identity,status,config}) {
  return {amp:identity.amp,bridged:status.bridged,limiters:config.outputs}
}

export const toCdb = db => Math.round(db*100)
export const validVolume = cdb => Number.isInteger(cdb) && cdb>=fusion.volume[0]*100 && cdb<=fusion.volume[1]*100

export function moduleValues(s) {
  return Object.fromEntries(Object.keys(fusion.moduleOptions).map(key=>[key,s[key]]))
}

const presetBits={eq:16,lockVolume:32,adcDigitalOut:64,lockSource:128}
export function controlValues(status,preset=status.preset) {
  const [ch1,ch2,ch3]=status.muted
  const values={preset:status.preset,input:status.presets[preset-1].code,route:status.route,bridged:status.bridged,
    volumeCdb:toCdb(status.volume),mute:status.mute,ch1,ch2,ch3,...powerValues(status),...moduleValues(status)}
  for (const [i,p] of status.presets.entries()) {
    const n=i+1
    values['input'+n]=p.code
    values['offset'+n]=toCdb(p.offset)
    for (const key of Object.keys(presetBits)) values[key+n]=p[key]
  }
  return values
}

export function powerValues(s) {
  return {startupCdb:s.startup===null?null:toCdb(s.startup),standby:s.standby,
    standbyMode:s.standbyMode,detect:s.detect,wakeOnLine:s.wakeOnLine,softclip:s.softclip}
}

const optionBits={detect:1,bridged:2,wakeOnLine:8,softclip:16}
const integer=(n,min,max)=>Number.isInteger(n) && n>=min && n<=max
export function controlProblem({identity,status},base,patch) {
  const preset=Object.hasOwn(patch,'preset')?patch.preset:base.preset
  if (!integer(preset,1,fusion.presets)) return 'Select preset 1, 2 or 3.'
  if (base.preset!==status.preset) return 'The device preset changed. Review the current settings.'
  const old=controlValues(base,preset),now=controlValues(status,preset)
  if (!validVolume(now.volumeCdb) || status.presets.some(p=>!integer(p.code,0,inputs.length-1)))
    return 'Unrecognised volume or input on the device. Cannot apply settings.'
  const mutes=['mute',...muteChannels(identity).map(n=>'ch'+n)]
  for (const [key,value] of Object.entries(patch)) {
    const option=fusion.moduleOptions[key]
    const fieldName=key.slice(0,-1),n=key.at(-1)
    if (key==='volumeCdb') {
      if (!validVolume(value)) return 'Enter −96 to +18 dB in steps of 0.01 dB.'
    } else if (Object.hasOwn(fusion.moduleOptions,key)) {
      if (!Number.isInteger(value) || !option.choices[value]) return 'Choose a supported '+option.label.toLowerCase()+'.'
    } else if (key==='input' || /^input[123]$/.test(key)) {
      if (!integer(value,0,inputs.length-1)) return 'Select a supported input.'
    } else if (key==='route') {
      if (!integer(value,0,4)) return 'Select a supported digital route.'
    } else if (/^offset[123]$/.test(key)) {
      if (!integer(value,...fusion.presetOffset.map(toCdb))) return 'Invalid preset volume offset.'
    } else if (/^[123]$/.test(n) && Object.hasOwn(presetBits,fieldName)) {
      if (typeof value!=='boolean') return 'Invalid preset flag.'
    } else if (key==='startupCdb') {
      if (value!==null && !validVolume(value)) return 'Choose last volume or −96 to +18 dB in 0.01 dB steps.'
    } else if (key==='standby') {
      if (!integer(value,...fusion.standby)) return 'Enter a standby delay of 1–255 whole minutes.'
    } else if (key==='standbyMode') {
      if (!integer(value,0,fusion.standbyModes.length-1)) return 'Select Off or Low power.'
    } else if (key!=='preset' && (!(mutes.includes(key) || Object.hasOwn(optionBits,key)) || typeof value!=='boolean'))
      return 'Unsupported device control.'
    if (old[key]!==now[key]) {
      const field=option?.label??({volumeCdb:'Volume',input:'P'+preset+' input',mute:'Master mute',
        startupCdb:'Start-up volume',standby:'Standby delay',standbyMode:'Standby mode',detect:'Signal detection',
        wakeOnLine:'Wake on line',softclip:'Softclip',route:'Digital route',bridged:'Bridge mode'})[key]??
        (key.startsWith('ch')?key.toUpperCase()+' mute':'P'+n+' '+
          ({input:'input',eq:'Common EQ',offset:'volume offset',...fusion.presetFlags})[fieldName])
      return field+' changed on the device. Review the current settings.'
    }
  }
  return ''
}

function control({state,lastStatus:raw},base,patch) {
  const problem=controlReason(state) || controlProblem({...state,status:parseStatus(raw)},base,patch)
  check(!problem,problem)
  const packet=new Uint8Array(fusion.usb.reportBytes)
  // Bytes 1 and 5 are unused. Byte 23 can trigger special EEPROM writes.
  packet[0]=5
  packet.set(raw.subarray(2,5),2)
  packet.set(raw.subarray(6,23),6)
  packet[2]=patch.preset??raw[2]
  const data=new DataView(packet.buffer)
  if ('volumeCdb' in patch) data.setInt16(3,patch.volumeCdb,true)
  if ('startupCdb' in patch) data.setInt16(21,patch.startupCdb??-20000,true)
  if ('standby' in patch) packet[8]=patch.standby
  if ('standbyMode' in patch) packet[7]=patch.standbyMode
  for (const [key,bit] of Object.entries(optionBits))
    if (key in patch) packet[9]=(packet[9]&~bit)|(patch[key]?bit:0)
  if ('linkRole' in patch) packet[9]=(packet[9]&~4)|(patch.linkRole<<2)
  if ('dacFilter' in patch) packet[10]=(packet[10]&~7)|patch.dacFilter
  if ('dacSound' in patch) packet[10]=(packet[10]&~24)|(patch.dacSound<<3)
  if ('dacNoise' in patch) packet[10]=(packet[10]&31)|(patch.dacNoise<<5)
  // Both thresholds share one EEPROM byte. Preserve the other selector and unused bits.
  let levels=raw[27]
  if ('detectOn' in patch) levels=(levels&~3)|patch.detectOn
  if ('detectOff' in patch) levels=(levels&~12)|(patch.detectOff<<2)
  if (levels!==raw[27]) {
    packet[23]=4
    packet[27]=levels
  }
  if ('route' in patch) packet[11]=patch.route
  for (let n=1;n<=fusion.presets;n++) {
    const at=11+n,input=patch['input'+n]??(n===packet[2]?patch.input:undefined)
    if (input!==undefined) packet[at]=(packet[at]&0xf0)|input
    for (const [key,bit] of Object.entries(presetBits))
      if (key+n in patch) packet[at]=(packet[at]&~bit)|(patch[key+n]?bit:0)
    if ('offset'+n in patch) data.setInt16(13+2*n,patch['offset'+n],true)
  }
  for (const [key,bit] of Object.entries({mute:128,ch1:1,ch2:2,ch3:4}))
    if (key in patch) packet[6]=(packet[6]&~bit)|(patch[key]?bit:0)
  if (settingsMatch(packet,raw)) return null
  const accept=p=>settingsMatch(packet,p)
  return async (exchange,latestStatus)=>{
    await exchange('control',{packet,reply:5,accept})
    if (packet[23]&4)
      check(bytes(await exchange('detector'))[0x1c]===levels,'Detector thresholds differ in EEPROM.')
    // Unsolicited status can match the command. Verify a separate read and the latest report.
    const result=await exchange('status')
    check(accept(result) && accept(latestStatus()),'Device settings differ from the command.')
  }
}

function settingsMatch(command,p) {
  if (p?.length!==fusion.usb.reportBytes || p[0]!==5) return false
  for (let i=2;i<=22;i++) if (i!==5 && command[i]!==p[i]) return false
  return !(command[23]&4) || command[27]===p[27]
}

// PIC 1.51 derives the count from ConfiguredAmp and ThirdChannel, independently of Module.
const outputCount=(amp,third)=>(fusion.singleOutputAmps.includes(amp)?1:2)+Number(third)

export function hardwareValues({identity,config}) {
  return {moduleCode:config.moduleCode,third:identity.third,stereo:config.stereo,fanEnabled:config.fanEnabled}
}

export function hardwareProblem(board,base,patch) {
  const id=board.identity
  if (!id.amp || !amps[id.amp] || id.outputs!==outputCount(id.amp,id.third))
    return 'Unrecognised amplifier or channel layout. Hardware editing is unavailable.'
  const old=hardwareValues(base),now=hardwareValues(board)
  for (const [key,value] of Object.entries(patch)) {
    if (/^limiter[123]$/.test(key)) {
      const index=Number(key.at(-1))-1
      if (!validLimiterBank(value)) return 'Invalid limiter settings.'
      const words=config=>JSON.stringify(limiter.comparison(config.outputs[index]))
      if (words(board.config)!==words(base.config)) return 'Limiter changed on the device. Read again before editing.'
      continue
    } else if (key==='amp') {
      if (!integer(value,1,amps.length-1) || outputCount(value,id.third)!==id.outputs)
        return 'Choose an amplifier with the same physical output layout.'
      if (base.identity.amp!==id.amp) return 'Amplifier changed. Read the device again.'
      continue
    } else if (key==='moduleCode') {
      if (!integer(value,1,modules.length-1)) return 'Select a recognised module type.'
    } else if (!Object.hasOwn(now,key) || typeof value!=='boolean') return 'Unsupported hardware setting.'
    if (old[key]!==now[key]) return 'Hardware settings changed on the device. Read again before editing.'
  }
  if (id.hardware===0x90 && patch.third) return 'CH3 is unavailable on hardware 0x90.'
  return ''
}

// 66/01 rewrites the complete block. Never echo the formatter argument, gain
// placeholders, detected hardware or undefined bytes. Preserve raw Q8.24 words.
const hardwareRanges=[[10,12],[13,18],[20,62]]
function configuration({board,state},base,patch) {
  checkTarget(board,base)
  const problem=controlReason(board) || hardwareProblem(board,base,patch)
  check(!problem,problem)
  const {identity:id,raw}=board
  view(raw,0x66)
  check(!(raw[14]&0x7e),'Unrecognised hardware flags. Cannot preserve this layout.')
  const packet=new Uint8Array(fusion.usb.reportBytes)
  packet.set([0x66,1])
  for (const [start,end] of hardwareRanges) packet.set(raw.subarray(start,end),start)
  const desired={amp:id.amp,...hardwareValues(board),...patch}
  packet[10]=desired.amp
  packet[11]=desired.moduleCode
  packet[13]=Number(desired.third)
  packet[14]=Number(desired.fanEnabled) | (desired.stereo?128:0)
  const data=new DataView(packet.buffer)
  for (const n of fusion.outputs) {
    const l=patch['limiter'+n]
    if (!l) continue
    check(state.status.bridged===base.status.bridged,'Bridge mode changed on the device.')
    for (const [j,key] of ['threshold','attack','release'].entries())
      data.setInt32(20+12*j+4*(n-1),coefficientWord(l[key]),true)
    packet[55+n]=l.ohms*fusion.limiter.loadScale
    if (l.watts!==undefined) packet[58+n]=l.watts/fusion.limiter.powerStep
  }
  const matches=p=>p[0]===0x66 && p[12]===id.hardware &&
    hardwareRanges.every(([start,end])=>packet.subarray(start,end).every((v,i)=>v===p[start+i]))
  if (matches(raw)) return null
  const expected={
    identity:{...id,amp:desired.amp,third:desired.third,outputs:outputCount(desired.amp,desired.third)},
    config:{moduleCode:desired.moduleCode,stereo:desired.stereo},serial:board.serial,
  }
  return async exchange=>{
    const echo=await exchange('configuration-write',{packet,reply:0x66})
    // r[1] is not an acknowledgement. Independently query 06 01 and 06 03.
    const result=await verifyTarget(exchange,expected)
    check(matches(echo) && matches(result.raw),'Hardware readback differs from the configuration sent.')
    return {identity:result.identity,config:result.config}
  }
}

function report(...fields) {
  const packet=new Uint8Array(fusion.usb.reportBytes)
  packet.set(fields)
  return {packet,reply:packet[0]}
}

const same=(a,b)=>a.length===b?.length && a.every((v,i)=>v===b[i])
const memory=address=>report(0x65,32,address,address>>8)

// Physical bank numbers are independent of the speaker's acoustic order.
function location(key) {
  const match=/^p([123])c([0123])$/.exec(key)
  check(match,'Invalid FusionAmp bank.')
  const [,preset,ch]=match.map(Number)
  return {preset,ch,size:ch?512:256,
    address:ch?0xe00+(preset-1)*0x600+(ch-1)*512:0xb00+(preset-1)*256}
}

function bankKeys(state) {
  return state.status.presets.flatMap((_,i)=>[0,...muteChannels(state.identity)].map(ch=>'p'+(i+1)+'c'+ch)).concat('mix')
}

async function readBanks(exchange,keys) {
  const banks={}
  for (const key of keys) {
    if (key==='mix') {
      banks.mix=(await exchange('mixer-read',report(0x67,0))).slice(2,38)
      continue
    }
    const {size,address}=location(key)
    const image=banks[key]=new Uint8Array(size)
    for (let i=0;i<size;i+=32)
      image.set(bytes(await exchange('bank-read',memory(address+i))),i)
  }
  return banks
}

async function storeBlock(exchange,address,block) {
  const lo=address&255,hi=address>>8
  const send=async (name,fields,status=0)=>{
    const reply=await exchange(name,report(0x64,...fields))
    check(reply[1]===status && reply[2]===lo && reply[3]===hi,'Unexpected EEPROM write response.')
  }
  await send('bank-begin',[0,lo,hi])
  for (let i=0;i<128;i+=32)
    await send('bank-append',[1,32,...block.subarray(i,i+32)],i===96?1:0)
  await send('bank-commit',[2,0])
  await new Promise(resolve=>setTimeout(resolve,20))
  for (let i=0;i<128;i+=32) {
    const data=bytes(await exchange('bank-readback',memory(address+i)))
    check(same(data,block.subarray(i,i+32)),'EEPROM readback differs from the data sent.')
  }
}

function writeBanks({current,state},base,patch) {
  const changed=[]
  for (const [key,image] of Object.entries(patch)) {
    check(bankKeys(state).includes(key),'Check the active device outputs.')
    check(same(current[key],base[key]),'Preset data changed on the device. Read again before writing.')
    check(image.length===(key==='mix'?36:location(key).size),'Incomplete bank image.')
    if (key==='mix' || !same(image,current[key])) changed.push(key)
  }
  if (!changed.length) return null
  return async exchange=>{
    const written=[]
    for (const key of changed) {
      const image=patch[key]
      if (key==='mix') {
        const echo=await exchange('mixer-write',report(0x67,1,...image))
        const read=await exchange('mixer-read',report(0x67,0))
        check([echo,read].every(p=>same(image,p.subarray(2,38))),'Mixer readback differs from the data sent.')
        continue
      }
      const bank=location(key)
      for (let i=0;i<image.length;i+=128) {
        const block=image.subarray(i,i+128)
        if (!same(block,current[key].subarray(i,i+128))) await storeBlock(exchange,bank.address+i,block)
      }
      written.push(bank)
    }
    const status=parseStatus(await exchange('status'))
    const active=written.filter(b=>b.preset===status.preset)
    // The channel loader continues into Common EQ on its own.
    if (active.some(b=>b.ch)) {
      const reply=await exchange('preset-reload',report(8,2))
      check(reply[1]===1,'Preset reload request rejected.')
    } else if (active.length) await exchange('eq-reload',report(0x64,3))
    return {banks:{...state.banks,...patch},status,reloadRequested:active.length>0}
  }
}

export const fusionHid={
  ...fusion.usb,checkProduct,
  opcode:p=>p[0],statusOpcode:5,request,snapshot,parseStatus,
  info:({config,identity,status})=>({
    model:config.model,outputs:identity.outputs,preset:status.preset,
    firmware:`DSP ${identity.firmware??'unknown'} · MCU build ${identity.build}`,
  }),
  controlReason,verifyTarget,control,configuration,bankKeys,readBanks,writeBanks,
  controlProblem,controlValues,hardwareProblem,hardwareValues,powerValues,muteChannels,deviceLimiter,toCdb,
}
