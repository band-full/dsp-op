const digitalRoutes=['Left','Right','L + R','User mixer','Mono']
const amplifiers = [
  ['Unknown'], ['NC122MP',1.083,.4629], ['NC252MP',1.07,.7559],
  ['NC250MP',1.075,.6094], ['NC500MP',1.075,.8783], ['NC502MP',1.075,1],
  ['NCAS500MP',1.08,.5338], ['NCAS1000MP',1.07,.7559], ['NC52MP',1.075,1],
]

// Stock FusionAmp 1.51. Paths use visible output numbers, limiter banks use physical channels.
export default Object.freeze({
  id:'fusionamp-1.51', name:'FusionAmp 1.51', controller:'PIC18', chip:'ADAU1450',
  usb:{id:'fusionamp-pic18',name:'FusionAmp',filter:{vendorId:0x04d8,productId:0xff89,usagePage:0xff00,usage:1},reportId:0,reportBytes:64},
  oemCode:1, models:['Unknown','OEM','FA122','FA123','FA251','FA252','FA253','FA501','FA502','FA503'],
  singleOutputAmps:[3,4], dualOutputModels:[2,5,8],
  controlInputs:['Auto','XLR','RCA','SUB','S/PDIF','AES','Optical','Bluetooth'],
  faults:['Temperature sensor','Overtemperature','Auxiliary voltage','DC error','Power failure','I²C bus','I²C device 0x71'],
  warnings:['Temperature','Analog clip','Digital clip'],
  meterReference:4096,
  rate:93750, presets:3, common:9, channel:15, fir:false,
  coefficientFormat:'Q8.24', fractionalBits:24, mixScale:256, gainInFirstSection:true,
  commonTypes:['PK','LS','HS','BQ'],
  commonParams:{editor:'HFD', digits:3, gain:[-32.768,32.767], q:[.001,32.767]},
  minFrequency:1, trim:[-96,24],
  delaySamples:{1:4500,2:4500,3:3000},
  outputs:[1,2,3], defaultOutputs:2, families:{1:'xx1 · 1 output',2:'xx2 · 2 outputs',3:'xx3 · 3 outputs'},
  layouts:{
    1:{1:[1],2:[1,3],3:[1,2,3]},
    2:{2:[1,2],3:[1,2,3]},
    3:{3:[1,2,3]},
  },
  inputs:['Digital','S/PDIF','AES','Optical','Bluetooth','XLR','RCA','SUB'],
  analogInputs:['XLR','RCA','SUB'],
  digitalRoutes, sources:[...digitalRoutes,'Analog'],
  mixerRequires:{oem:'OEM module',stereo:'StereoDSP'},
  signals:{eq:'EQ · unity input',left:'Left input',right:'Right input',both:'L = R · routed'},
  volume:[-96,18], volumeMayUnmute:true, standby:[1,255], standbyModes:['Off','Low power'],
  systemDefaults:{
    oem:false, stereo:false, startup:-40, last:false, standby:20,
    detect:true, softclip:true, standbyMode:0, wakeOnLine:false, amp:0, bridged:false,
  },
  copyOptions:{limiters:'Limiter & softclip',power:'Power'},
  hardwareKeys:['outputs','oem','stereo','fanEnabled'],
  powerKeys:['startupCdb','standby','standbyMode','detect','wakeOnLine','softclip'],
  limiter:{
    amplifiers, amps:amplifiers.map(([name])=>name),
    defaults:{threshold:20,attack:.97,release:.99995,ohms:4},
    maxThreshold:20, maxCoefficient:.99999, minTimeCoefficient:.9, maxTimeCoefficient:.99995,
    load:[1,25], loadScale:10, powerStep:5,
    attackMs:.025, releaseMs:.0048, releaseOffsetMs:5,
    attackRange:[.25,999.9], releaseRange:[5,101],
    gain:18.836490894898006, highGain:37.583740428844415, highGainAmps:[6,7],
    reference:2.81, tweeter:{gain:9.440608762859235,reference:3.05,scale:1.1},
  },
})
