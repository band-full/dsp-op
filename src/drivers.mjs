import fusion from './profiles/fusion.mjs'
import * as dsp from './drivers/fusion.mjs'
import { fusionHid } from './drivers/fusion-hid.mjs'
import * as settings from './drivers/fusion-settings.mjs'

const drivers=new Map([[fusion.id,{profile:fusion,dsp,hid:fusionHid,settings}]])
export const defaultProfile=fusion
export const profileFor=mod=>driverFor(mod.profile).profile

export function driverFor(id) {
  const driver=drivers.get(id)
  if (!driver) throw new Error('Unsupported device profile.')
  return driver
}
