// Sessions belong to this tab. Opening a project never grants access to USB.
const claimed=new WeakSet()
const failure=(operation,e)=>e.name==='TimeoutError'?'timeout':operation

export function checkInterface(device,{filter,reportId,reportBytes,checkProduct}) {
  if (device.vendorId!==filter.vendorId || device.productId!==filter.productId)
    throw new Error('Choose a USB device matching the selected profile.')
  checkProduct?.(device)
  const matches=reports=>reports?.length===1 && reports[0].reportId===reportId &&
    reports[0].items?.reduce((bits,i)=>bits+i.reportSize*i.reportCount,0)===reportBytes*8
  const visit=c=>(c.usagePage===filter.usagePage && c.usage===filter.usage &&
    matches(c.inputReports) && matches(c.outputReports)) || c.children?.some(visit)
  if (!device.collections?.some(visit))
    throw new Error(`Expected ${reportBytes}-byte HID reports with ID ${reportId}.`)
}

export function hidSupport(env=globalThis) {
  if (!env.isSecureContext) return 'WebHID needs HTTPS or localhost. The project editor still works offline.'
  if (!env.navigator?.hid?.requestDevice) return 'WebHID is unavailable. Use desktop Chrome or Edge, or Chrome 158+ on Android 17 QPR1 or later. You can still edit offline.'
  return ''
}

export class HidSession {
  #pending
  #sendPending=false
  #skipPoll=false

  constructor(protocol,changed=()=>{},timeout=2500) {
    this.protocol=protocol
    this.timeout=timeout
    this.changed=changed
    this.log=[]
    this.busy=false
    this.stale=false
    this.closed=false
    this.onInput=e=>this.#input(e)
    this.onDisconnect=e=>{
      if (e.device===this.device) void this.close('USB disconnected. Reconnect to read the device again.','disconnect')
    }
  }

  #record(operation,result,start,stage) {
    const event={at:new Date().toISOString(),operation,result,ms:Math.round(performance.now()-start)}
    if (stage) event.stage=stage
    this.log.push(event)
    if (this.log.length>100) this.log.shift()
  }

  get info() {
    return this.state && this.protocol.info(this.state)
  }

  diagnostics() {
    // No device strings, serial, project data, raw payloads or browser exception text.
    return {profile:this.protocol.id,reportBytes:this.protocol.reportBytes,events:this.log.slice()}
  }

  async connect(hid,grantedDevice,{banks=false}={}) {
    if (this.closed || this.busy || this.device) throw new Error('Session already used.')
    this.busy=true
    const start=performance.now()
    let operation='choose'
    try {
      const devices=grantedDevice?[grantedDevice]:await hid.requestDevice({filters:[{...this.protocol.filter}]})
      if (this.closed || !devices.length) return false
      if (devices.length!==1) throw new Error('Choose one device for this speaker.')
      const [device]=devices
      operation='descriptor'
      checkInterface(device,this.protocol)
      if (claimed.has(device) || device.opened) throw new Error('This device is already in use. Disconnect it from the other speaker first.')
      claimed.add(device)
      this.device=device
      this.hid=hid
      hid.addEventListener('disconnect',this.onDisconnect)
      device.addEventListener('inputreport',this.onInput)
      operation='open'
      this.opening=device.open()
      this.changed('opening')
      await this.opening
      if (this.closed) return false
      this.#record(operation,'ok',start)
      operation='snapshot'
      if (!await this.#snapshot(banks)) return false
      this.#record(operation,'ok',start)
      return true
    } catch (e) {
      if (this.closed || (operation==='choose' && e.name==='NotFoundError')) return false
      this.#record(operation,'failed',start)
      const message=operation==='open'?'Cannot open this device. Close other USB clients and reconnect.':
        operation==='choose'?`WebHID request failed (${e.name}). ${e.message}`:e.message
      await this.close(message,failure(operation,e))
      return false
    } finally { this.busy=false }
  }

  #input(e) {
    if (this.closed || e.device!==this.device) return
    const {reportId,data}=e
    if (reportId!==this.protocol.reportId || data?.byteLength!==this.protocol.reportBytes) {
      void this.close('Malformed HID report. Check the device and reconnect.','report')
      return
    }
    const p=new Uint8Array(data.buffer,data.byteOffset,data.byteLength).slice()
    const opcode=this.protocol.opcode(p)
    if (opcode===this.protocol.statusOpcode) {
      // A late status report between polls cannot make a timed-out session fresh.
      if (this.stale && !this.#pending) return
      this.lastStatus=p
    }
    if (opcode===this.#pending?.reply && (!this.#pending.accept || this.#pending.accept(p))) this.#pending.resolve(p)
    else if (opcode===this.protocol.statusOpcode && this.state && !this.stale) {
      // Unsolicited telemetry cannot satisfy a configuration or memory read.
      try { this.#status(p) } catch (e) { void this.close(e.message,'status') }
    }
  }

  #status(p) {
    this.state.status=this.protocol.parseStatus(p)
    this.stale=false
    this.updated=Date.now()
    this.changed('status')
  }

  async #snapshot(banks=!!this.state?.banks) {
    const state=await this.protocol.snapshot(name=>this.#read(name),this.state)
    if (banks && this.protocol.readBanks && !this.protocol.controlReason(state))
      state.banks=await this.protocol.readBanks((name,request)=>this.#exchange(name,request),this.protocol.bankKeys(state))
    if (this.closed) return false
    // Telemetry may have arrived after the status query, during the remaining reads.
    state.status=this.protocol.parseStatus(this.lastStatus)
    this.state=state
    this.stale=false
    this.updated=Date.now()
    return true
  }

  #read(name) {
    return this.#exchange(name,this.protocol.request(name))
  }

  async #exchange(name,{packet,reply,accept}) {
    if (this.closed || !this.device?.opened || this.#pending) throw new Error('USB session unavailable.')
    const start=performance.now()
    let timer,stage='send'
    try {
      const answer=new Promise((resolve,reject)=>{ this.#pending={reply,accept,resolve,reject} })
      const timeout=new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(new DOMException('Device timed out. Reconnect to read fresh data.','TimeoutError')),this.timeout)
      })
      // Report ID is a separate argument. Bound both the send and response wait.
      // WebHID cannot cancel sendReport. Never stack another poll on a slow send.
      const sending=this.device.sendReport(this.protocol.reportId,packet)
      this.#sendPending=true
      const sent=Promise.resolve(sending)
        .then(()=>{ stage='reply' })
        .finally(()=>{ this.#sendPending=false })
      const [,p]=await Promise.race([Promise.all([sent,answer]),timeout])
      this.#record(name,accept?'matched':'ok',start)
      return p
    } catch (e) {
      this.#record(name,e.name==='TimeoutError'?'timeout':'failed',start,stage)
      throw e
    } finally {
      clearTimeout(timer)
      this.#pending=null
    }
  }

  async poll() {
    // The timeout can land on the next timer tick. Give late, unnumbered
    // status replies a quiet interval after the previous send settles.
    if (this.stale && this.#skipPoll) {
      if (!this.#sendPending) this.#skipPoll=false
      return false
    }
    return this.refresh()
  }

  async refresh(full=false,banks) {
    if (this.closed || !this.state || this.busy || this.#sendPending) return false
    this.busy=true
    try {
      if (full) {
        if (!await this.#snapshot(banks)) return false
        this.changed('snapshot','read')
      } else {
        await this.#read('status')
        if (this.closed) return false
        this.#status(this.lastStatus)
      }
      return true
    } catch (e) {
      // Only a status poll is disposable. Snapshots, preflight and write
      // verification keep their strict failure handling.
      if (!full && e.name==='TimeoutError' && !this.closed && this.device?.opened) {
        const first=!this.stale
        this.stale=true
        this.#skipPoll=true
        this.changed('stale',first?'timeout':undefined)
      } else await this.close(e.message,failure(full?'snapshot':'status',e))
      return false
    } finally { this.busy=false }
  }

  async #preflight(inspect) {
    try {
      const board=await this.protocol.verifyTarget(name=>this.#read(name),this.state)
      await this.#read('status')
      if (!this.closed) this.#status(this.lastStatus)
      const current=await inspect?.((name,request)=>this.#exchange(name,request))
      return {board,current}
    } catch (e) {
      await this.close(e.message,failure('preflight',e))
      throw e
    }
  }

  apply(changes,expected=this.state?.status,reference='') {
    return this.#commit(this.protocol.control,changes,expected,reference)
  }

  configure(changes,expected=this.state,reference='') {
    return this.#commit(this.protocol.configuration,changes,expected,reference)
  }

  writeBanks(patch,expected,reference='') {
    const keys=Object.keys(patch)
    return this.#commit(this.protocol.writeBanks,patch,expected,reference,
      exchange=>this.protocol.readBanks(exchange,keys))
  }

  #commit(prepare,changes,expected,reference,inspect) {
    // Freeze the intent before any I/O. A new status replaces the old object.
    const patch=structuredClone(changes),base=structuredClone(expected)
    return this.#transfer(reference,inspect,target=>prepare(target,base,patch))
  }

  async #transfer(reference,inspect,prepare) {
    if (this.closed || !this.state) throw new Error('Reconnect to read the device first.')
    if (this.stale) throw new Error('Device status is stale. Wait for a fresh read before applying changes.')
    if (this.busy) throw new Error('USB busy. Wait for the current operation to finish.')
    const reason=this.protocol.controlReason(this.state,reference)
    if (reason) throw new Error(reason)
    this.busy=true
    try {
      const {board,current}=await this.#preflight(inspect)
      if (this.closed) throw new Error('Disconnected before applying changes.')
      let command
      try {
        command=prepare({board,current,state:this.state,lastStatus:this.lastStatus})
      } catch (e) {
        // A preflight conflict is a new device snapshot, not a failed USB write.
        this.state={...this.state,config:board.config}
        if (current) this.state.banks={...this.state.banks,...current}
        this.changed('snapshot')
        throw e
      }
      if (!command) return false
      await this.#writeAndVerify(command)
      return true
    } finally { this.busy=false }
  }

  async #writeAndVerify(command) {
    this.unverified=true
    const start=performance.now()
    try {
      const exchange=(name,request=this.protocol.request(name))=>this.#exchange(name,request)
      const updated=await command(exchange,()=>this.lastStatus)
      if (this.closed) throw new Error('Disconnected during verification.')
      this.unverified=false
      this.#record('verify','ok',start)
      if (updated) {
        this.state={...this.state,...updated}
        if (updated.status) this.state.status=this.protocol.parseStatus(this.lastStatus)
        if (updated.identity && this.state.banks && this.protocol.bankKeys(this.state).some(key=>!this.state.banks[key]))
          this.state.banks=await this.protocol.readBanks(exchange,this.protocol.bankKeys(this.state))
        this.changed('snapshot')
      } else this.#status(this.lastStatus)
    } catch (e) {
      if (this.unverified) this.#record('verify','failed',start)
      await this.close(e.message,failure('verify',e))
      throw new Error(this.error)
    }
  }

  async close(error='',reason) {
    if (this.closed) return
    this.closed=true
    if (this.unverified) error='Write unverified. Check the device before another change. '+error
    this.error=error
    this.state=null
    this.#record('close',error?'failed':'ok',performance.now())
    this.#pending?.reject(new Error('Device disconnected.'))
    const device=this.device
    this.hid?.removeEventListener('disconnect',this.onDisconnect)
    device?.removeEventListener('inputreport',this.onInput)
    this.changed('close',reason)
    if (device) {
      try {
        // Keep the reservation until a late open has settled and the handle is closed.
        if (!device.opened) await this.opening
        if (device.opened) await device.close()
      }
      catch { /* The physical device may have disappeared. */ }
      finally {
        claimed.delete(device)
        this.device=this.hid=this.lastStatus=null
      }
    }
  }
}
