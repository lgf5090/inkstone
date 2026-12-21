

import type { DriverContext, MountDriver } from './contract'
import { Yun139DriverUpload } from './yun139-driver-upload'

export class Yun139Driver extends Yun139DriverUpload {
}

export function create139Driver(ctx: DriverContext): MountDriver {
  return new Yun139Driver(ctx)
}
