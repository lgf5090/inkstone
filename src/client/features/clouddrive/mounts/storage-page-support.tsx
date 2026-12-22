

import { formatBytes } from '../../../lib/time'
import { t } from '../../../lib/i18n'
import type { MessageKey } from '@shared/locales/en-US'

import { Checkbox, Field, Input, Select } from '../../../components/form'

import { cloudDriveErrorKey } from '../api'

import { formatEntryDate } from '../files/format'
import { findCloudDriveDriver, type CloudDriveDriverDefinition, type CloudDriveDriverField } from '@shared/clouddrive/drivers'
import { type Storage, type StorageType } from './shared'

export function storageErrorMessage(error: unknown): string {
  return t(cloudDriveErrorKey(error) as MessageKey)
}

export interface StorageForm {
  name: string
  type: StorageType
  status: 'enabled' | 'disabled'
  isDefault: boolean
  provider: string
  endpoint: string
  bucketName: string
  region: string
  pathStyle: boolean
  rootPath: string
  customHost: string
  baseUrl: string
  repo: string
  branch: string
  repoType: 'model' | 'dataset'
  revision: string
  channelId: string
  chatId: string
  driveId: string
  folderId: string
  accessKeyId: string
  secretAccessKey: string
  username: string
  password: string
  token: string
  refreshToken: string
  clientId: string
  clientSecret: string
  botToken: string
  capacityValue: string
  capacityUnit: CapacityUnit
  defaultPath: string
  urlProxy: string
  readQuota: boolean
  apiKeyVisible: boolean
  /** Values of the fields a driver declares in the shared registry, keyed by field key. */
  driverValues: Record<string, string>
}

export const LEGACY_FORM_TYPES: ReadonlySet<string> = new Set([
  's3', 'webdav', 'huggingface', 'discord', 'telegram',
])

export function schemaDefaults(definition: CloudDriveDriverDefinition | null): Record<string, string> {
  const values: Record<string, string> = {}
  for (const field of definition?.fields ?? []) {
    if (field.defaultValue !== undefined) values[field.key] = String(field.defaultValue)
  }
  return values
}

export function driverFieldValue(field: CloudDriveDriverField, values: Record<string, string>): string {
  return values[field.key] ?? String(field.defaultValue ?? '')
}

export function driverAuthSatisfied(
  definition: CloudDriveDriverDefinition | null,
  values: Record<string, string>,
  hasExistingCredentials: boolean,
): boolean {
  if (!definition?.authAnyOf?.length) return true
  return definition.authAnyOf.some((group) => group.every((key) => {
    const field = definition.fields.find((item) => item.key === key)
    const value = values[key]?.trim() ?? ''
    return Boolean(value) || Boolean(field && field.location === 'credentials' && hasExistingCredentials)
  }))
}

export function DriverFieldInput({
  field,
  value,
  hasCredentials,
  onChange,
}: {
  field: CloudDriveDriverField
  value: string
  hasCredentials: boolean
  onChange: (value: string) => void
}) {
  const label = t(field.labelKey as Parameters<typeof t>[0])
  const hint = field.hintKey ? t(field.hintKey as Parameters<typeof t>[0]) : undefined
  if (field.type === 'boolean') {
    return (
      <div className="space-y-1">
        <Checkbox checked={value !== 'false'} label={label} onChange={(next) => onChange(String(next))} />
        {hint && <p className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">{hint}</p>}
      </div>
    )
  }
  if (field.type === 'select') {
    return (
      <Field label={label} hint={hint} required={field.required}>
        <Select value={value} onChange={(event) => onChange(event.target.value)}>
          {(field.options ?? []).map((option) => (
            <option key={option.value} value={option.value}>{t(option.labelKey as Parameters<typeof t>[0])}</option>
          ))}
        </Select>
      </Field>
    )
  }
  return (
    <Field label={label} hint={hint} required={field.required}>
      <Input
        type={field.secret ? 'password' : field.type === 'number' ? 'number' : 'text'}
        value={value}
        placeholder={field.secret && hasCredentials ? t('clouddrive.admin.storage.secret_keep') : field.placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  )
}

export type CapacityUnit = 'B' | 'KB' | 'MB' | 'GB' | 'TB'

export const CAPACITY_UNITS: readonly { value: CapacityUnit; factor: number }[] = [
  { value: 'B', factor: 1 },
  { value: 'KB', factor: 1024 },
  { value: 'MB', factor: 1024 ** 2 },
  { value: 'GB', factor: 1024 ** 3 },
  { value: 'TB', factor: 1024 ** 4 },
]

export function splitCapacity(bytes: number | undefined): { value: string; unit: CapacityUnit } {
  if (!bytes || bytes <= 0) return { value: '', unit: 'GB' }
  let factor = 1024 ** 4
  let unit: CapacityUnit = 'TB'
  for (const candidate of CAPACITY_UNITS) {
    if (bytes >= candidate.factor) factor = candidate.factor
    else break
    unit = candidate.value
  }
  return { value: String(Math.round((bytes / factor) * 100) / 100), unit }
}

export function parseCapacity(value: string, unit: CapacityUnit): number | null {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return null
  const factor = CAPACITY_UNITS.find((candidate) => candidate.value === unit)?.factor ?? 1
  return Math.floor(number * factor)
}

export function blankForm(type: StorageType = 's3'): StorageForm {
  return {
    name: '', type, status: 'enabled', isDefault: false, provider: 'r2',
    endpoint: '', bucketName: '', region: 'auto', pathStyle: true, rootPath: '', customHost: '',
    baseUrl: '', repo: '', branch: '', repoType: 'model', revision: 'main',
    channelId: '', chatId: '', driveId: '', folderId: '',
    accessKeyId: '', secretAccessKey: '', username: '', password: '', token: '',
    refreshToken: '', clientId: '', clientSecret: '', botToken: '',
    capacityValue: '', capacityUnit: 'GB', defaultPath: '', urlProxy: '', readQuota: false, apiKeyVisible: false,
    driverValues: schemaDefaults(findCloudDriveDriver(type)),
  }
}

export function formFromStorage(storage: Storage): StorageForm {
  const config = storage.config
  const text = (key: string) => typeof config[key] === 'string' ? String(config[key]) : ''
  const form = blankForm(storage.type as StorageType)
  const capacity = splitCapacity(typeof config.capacityBytes === 'number' ? config.capacityBytes : undefined)
  return {
    ...form,
    name: storage.name,
    status: storage.status === 'disabled' ? 'disabled' : 'enabled',
    isDefault: storage.isDefault,
    provider: text('provider') || 'other',
    endpoint: text('endpoint'),
    bucketName: text('bucketName'),
    region: text('region') || 'auto',
    pathStyle: config.pathStyle !== false,
    rootPath: text('rootPath'),
    customHost: text('customHost'),
    baseUrl: text('baseUrl'),
    repo: text('repo'),
    branch: text('branch'),
    repoType: config.repoType === 'dataset' ? 'dataset' : 'model',
    revision: text('revision') || 'main',
    channelId: text('channelId'),
    chatId: text('chatId'),
    driveId: text('driveId'),
    folderId: text('folderId'),
    capacityValue: capacity.value,
    capacityUnit: capacity.unit,
    defaultPath: storage.defaultPath && storage.defaultPath !== '/' ? storage.defaultPath : '',
    urlProxy: text('urlProxy'),
    readQuota: storage.readQuota,
    apiKeyVisible: storage.apiKeyVisible,
    driverValues: Object.fromEntries(
      (findCloudDriveDriver(storage.type)?.fields ?? [])
        .filter((field) => field.location === 'config' && field.type !== 'boolean')
        .map((field) => [field.key, text(field.key) || String(field.defaultValue ?? '')])
        .concat(
          (findCloudDriveDriver(storage.type)?.fields ?? [])
            .filter((field) => field.location === 'config' && field.type === 'boolean')
            .map((field) => [field.key, config[field.key] === false ? 'false' : 'true']),
        ),
    ),
  }
}

export function storagePayload(form: StorageForm): {
  config: Record<string, unknown>
  credentials: Record<string, string>
  defaultPath: string
  readQuota: boolean
  apiKeyVisible: boolean
} {
  const config: Record<string, unknown> = {}
  const credentials: Record<string, string> = {}
  const capacity = parseCapacity(form.capacityValue, form.capacityUnit)
  if (capacity !== null) config.capacityBytes = capacity
  if (form.urlProxy.trim()) config.urlProxy = form.urlProxy.trim()
  const definition = findCloudDriveDriver(form.type)
  if (definition && !LEGACY_FORM_TYPES.has(form.type)) {
    for (const field of definition.fields) {
      const raw = form.driverValues[field.key] ?? ''
      if (field.location === 'config') {
        if (field.type === 'boolean') config[field.key] = raw !== 'false'
        else if (raw.trim()) config[field.key] = field.type === 'number' ? Number(raw) : raw.trim()
      } else if (raw.trim()) {
        credentials[field.key] = raw.trim()
      }
    }
    return {
      config, credentials,
      defaultPath: form.defaultPath.trim(), readQuota: form.readQuota, apiKeyVisible: form.apiKeyVisible,
    }
  }
  if (form.type === 's3') {
    Object.assign(config, {
      provider: form.provider, endpoint: form.endpoint.trim(), bucketName: form.bucketName.trim(),
      region: form.region.trim() || 'auto', pathStyle: form.pathStyle, rootPath: form.rootPath.trim(),
      ...(form.customHost.trim() ? { customHost: form.customHost.trim() } : {}),
    })
    if (form.accessKeyId) credentials.accessKeyId = form.accessKeyId
    if (form.secretAccessKey) credentials.secretAccessKey = form.secretAccessKey
  } else if (form.type === 'webdav') {
    Object.assign(config, { baseUrl: form.baseUrl.trim(), rootPath: form.rootPath.trim() })
    if (form.username) credentials.username = form.username
    if (form.password) credentials.password = form.password
  } else if (form.type === 'github') {
    Object.assign(config, { repo: form.repo.trim(), branch: form.branch.trim(), rootPath: form.rootPath.trim() })
    if (form.token) credentials.token = form.token
  } else if (form.type === 'huggingface') {
    Object.assign(config, { repo: form.repo.trim(), repoType: form.repoType, revision: form.revision.trim() || 'main', rootPath: form.rootPath.trim() })
    if (form.token) credentials.token = form.token
  } else if (form.type === 'discord') {
    Object.assign(config, { channelId: form.channelId.trim() })
    if (form.botToken) credentials.botToken = form.botToken
  } else if (form.type === 'telegram') {
    Object.assign(config, { chatId: form.chatId.trim() })
    if (form.botToken) credentials.botToken = form.botToken
  } else if (form.type === 'onedrive') {
    Object.assign(config, { driveId: form.driveId.trim(), rootPath: form.rootPath.trim() })
    if (form.token) credentials.accessToken = form.token
    if (form.refreshToken) credentials.refreshToken = form.refreshToken
    if (form.clientId) credentials.clientId = form.clientId
    if (form.clientSecret) credentials.clientSecret = form.clientSecret
  } else {
    Object.assign(config, { folderId: form.folderId.trim() || 'root', rootPath: form.rootPath.trim() })
    if (form.token) credentials.accessToken = form.token
    if (form.refreshToken) credentials.refreshToken = form.refreshToken
    if (form.clientId) credentials.clientId = form.clientId
    if (form.clientSecret) credentials.clientSecret = form.clientSecret
  }
  return {
    config, credentials,
    defaultPath: form.defaultPath.trim(), readQuota: form.readQuota, apiKeyVisible: form.apiKeyVisible,
  }
}

export function storageDetails(storage: Storage): { label: string; value: string }[] {
  const config = storage.config
  const text = (key: string) => typeof config[key] === 'string' ? String(config[key]) : ''
  const rows: { label: string; value: string }[] = []
  if (storage.type === 's3') {
    rows.push({ label: t('clouddrive.storage.endpoint'), value: text('endpoint') })
    rows.push({ label: t('clouddrive.storage.bucket'), value: text('bucketName') })
    rows.push({ label: t('clouddrive.storage.region'), value: text('region') || 'auto' })
    rows.push({ label: t('clouddrive.admin.storage.path_style'), value: t(config.pathStyle === false ? 'clouddrive.admin.storage.path_style_virtual' : 'clouddrive.admin.storage.path_style_path') })
  } else if (storage.type === 'webdav') {
    rows.push({ label: t('clouddrive.storage.base_url'), value: text('baseUrl') })
    rows.push({ label: t('clouddrive.storage.root_path'), value: text('rootPath') || '/' })
  } else if (storage.type === 'github' || storage.type === 'huggingface') {
    rows.push({ label: t('clouddrive.storage.repo'), value: text('repo') })
    rows.push({
      label: storage.type === 'github' ? t('clouddrive.storage.branch') : t('clouddrive.storage.revision'),
      value: (storage.type === 'github' ? text('branch') : text('revision')) || 'main',
    })
  } else if (storage.type === 'discord') {
    rows.push({ label: t('clouddrive.storage.channel_id'), value: text('channelId') })
  } else if (storage.type === 'telegram') {
    rows.push({ label: t('clouddrive.storage.chat_id'), value: text('chatId') })
  } else if (storage.type === 'onedrive') {
    rows.push({ label: t('clouddrive.storage.drive_id'), value: text('driveId') || '—' })
  } else {
    rows.push({ label: t('clouddrive.storage.folder_id'), value: text('folderId') || 'root' })
  }
  const capacity = typeof config.capacityBytes === 'number' && config.capacityBytes > 0 ? config.capacityBytes : null
  rows.push({
    label: t('clouddrive.admin.storage.capacity'),
    value: capacity
      ? t('clouddrive.admin.storage.used_of', { used: formatBytes(storage.usedBytes), total: formatBytes(capacity) })
      : t('clouddrive.admin.storage.used', { used: formatBytes(storage.usedBytes) }),
  })
  if (storage.defaultPath && storage.defaultPath !== '/') {
    rows.push({ label: t('clouddrive.admin.storage.default_path'), value: storage.defaultPath })
  }
  if (text('urlProxy')) rows.push({ label: t('clouddrive.admin.storage.url_proxy'), value: text('urlProxy') })
  if (storage.readQuota) rows.push({ label: t('clouddrive.admin.storage.read_quota'), value: t('clouddrive.admin.enabled') })
  if (storage.apiKeyVisible) rows.push({ label: t('clouddrive.admin.storage.api_key_visible'), value: t('clouddrive.admin.enabled') })
  rows.push({
    label: t('clouddrive.admin.last_test'),
    value: storage.lastTestStatus
      ? `${t(storage.lastTestStatus === 'ok' ? 'clouddrive.admin.test_ok' : 'clouddrive.admin.test_failed')} · ${formatEntryDate(storage.lastTestAt)}`
      : t('clouddrive.admin.never'),
  })
  rows.push({ label: t('clouddrive.admin.created'), value: formatEntryDate(storage.createdAt) })
  return rows
}
