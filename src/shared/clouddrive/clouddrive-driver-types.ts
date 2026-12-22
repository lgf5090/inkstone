/** Cloud drive driver group, capability, and field construction definitions. */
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
export const CLOUDDRIVE_DRIVER_GROUPS = ['china', 'international', 'object', 'virtual', 'protocol'] as const

export type CloudDriveDriverGroup = (typeof CLOUDDRIVE_DRIVER_GROUPS)[number]

export const CLOUDDRIVE_DRIVER_CAPABILITIES = [
  'read', 'write', 'mkdir', 'rename', 'move', 'copy', 'delete', 'directLink', 'range', 'share',
] as const

export type CloudDriveDriverCapability = (typeof CLOUDDRIVE_DRIVER_CAPABILITIES)[number]

/**
 * The drivers that complete authorization through the shared OAuth callback. The list is duplicated
 * from the worker provider table on purpose: the client only needs to know which buttons to show and
 * which callback path to print, never a client secret or a token endpoint.
 */
export const CLOUDDRIVE_OAUTH_DRIVER_IDS = [
  'onedrive', 'dropbox', 'google_drive', 'google_photo', 'yandex', 'aliyundrive_open', 'baidu_netdisk',
] as const

export function cloudDriveOAuthCallbackPath(driverId: string): string {
  return `/api/clouddrive/oauth/${driverId}/callback`
}

export function isCloudDriveOAuthDriver(driverId: string): boolean {
  return (CLOUDDRIVE_OAUTH_DRIVER_IDS as readonly string[]).includes(driverId)
}

export type CloudDriveDriverCapabilities = Readonly<Record<CloudDriveDriverCapability, boolean>>

export const CLOUDDRIVE_DRIVER_FIELD_TYPES = ['text', 'password', 'url', 'number', 'boolean', 'select'] as const

export type CloudDriveDriverFieldType = (typeof CLOUDDRIVE_DRIVER_FIELD_TYPES)[number]

export interface CloudDriveDriverField {
  key: string
  /** `clouddrive.driver.field.<key>` */
  labelKey: string
  type: CloudDriveDriverFieldType
  /** A secret is stored through the credential vault and never returned to the client. */
  location: 'config' | 'credentials'
  required?: boolean
  secret?: boolean
  defaultValue?: string | number | boolean
  placeholder?: string
  /** `clouddrive.driver.field.<key>_hint` */
  hintKey?: string
  options?: readonly { value: string; labelKey: string }[]
}

export interface CloudDriveDriverDefinition {
  id: string
  /** `clouddrive.driver.<id>` */
  nameKey: string
  group: CloudDriveDriverGroup
  /** False means the id is declared for the roadmap but cannot be selected yet. */
  implemented: boolean
  /** False for a driver that exists only as the built-in primary mount (R2). */
  mountable: boolean
  capabilities: CloudDriveDriverCapabilities
  fields: readonly CloudDriveDriverField[]
  /** The credential combinations that satisfy authentication; empty means no authentication. */
  authAnyOf?: readonly (readonly string[])[]
  /** `clouddrive.driver.reason.<id>` when an implemented driver has a platform limit. */
  noteKey?: string
}

export function capabilities(overrides: Partial<CloudDriveDriverCapabilities> = {}): CloudDriveDriverCapabilities {
  return {
    read: true, write: false, mkdir: false, rename: false, move: false,
    copy: false, delete: false, directLink: false, range: false, share: false,
    ...overrides,
  }
}

export const READ_ONLY = capabilities({ range: true })

export function fieldSlug(key: string): string {
  return key.replace(/[A-Z]/g, (character) => `_${character.toLowerCase()}`)
}

export function field(
  key: string,
  type: CloudDriveDriverFieldType,
  location: 'config' | 'credentials',
  extra: Partial<CloudDriveDriverField> = {},
): CloudDriveDriverField {
  return {
    key,
    labelKey: `clouddrive.driver.field.${fieldSlug(key)}`,
    type,
    location,
    ...(type === 'password' ? { secret: true } : {}),
    ...extra,
  }
}

/** `directLink` is the one capability whose id is not already a message-key segment. */
export function driverCapabilityKey(capability: CloudDriveDriverCapability): string {
  return capability === 'directLink' ? 'direct_link' : capability
}
