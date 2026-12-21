/**
 * The single declaration of every storage driver the CloudDrive can mount.
 *
 * The admin UI and the worker read this table, so a driver cannot appear as an option without a
 * definition and a configuration schema. `implemented` gates the dropdown: the 70 drivers that are
 * still to be ported are listed in the roadmap view with the reason instead of becoming dead options.
 *
 * Field labels and driver names are i18n keys. A driver's `fields` describe where each value lives:
 * `config` is returned to the client, `credentials` is encrypted in the vault and never echoed.
 */
import { CLOUDDRIVE_DRIVERS } from './clouddrive-driver-definitions'
import { CLOUDDRIVE_DRIVER_CAPABILITIES } from './clouddrive-driver-types'
import type { CloudDriveDriverCapability, CloudDriveDriverDefinition } from './clouddrive-driver-types'
export function findCloudDriveDriver(id: string): CloudDriveDriverDefinition | null {
  return CLOUDDRIVE_DRIVERS.find((driver) => driver.id === id) ?? null
}

export function mountableCloudDriveDrivers(): readonly CloudDriveDriverDefinition[] {
  return CLOUDDRIVE_DRIVERS.filter((driver) => driver.mountable)
}

export function implementedCloudDriveDrivers(): readonly CloudDriveDriverDefinition[] {
  return mountableCloudDriveDrivers().filter((driver) => driver.implemented)
}

export function writableCloudDriveDriver(type: string): boolean {
  const capabilities = findCloudDriveDriver(type)?.capabilities
  if (!capabilities) return false
  return capabilities.write || capabilities.mkdir || capabilities.rename
    || capabilities.move || capabilities.copy || capabilities.delete
}

export function driverCapabilityLabels(driver: CloudDriveDriverDefinition | null): CloudDriveDriverCapability[] {
  return driver ? CLOUDDRIVE_DRIVER_CAPABILITIES.filter((capability) => driver.capabilities[capability]) : []
}

export * from './clouddrive-driver-types'
export * from './clouddrive-driver-fields'
export * from './clouddrive-driver-definitions'
