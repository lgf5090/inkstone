/** Validation and normalization helpers for CloudDrive storage and mount inputs. */
import type { Context } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { checkTarget } from '../lib/outbound'
import { findCloudDriveDriver } from '@shared/clouddrive/drivers'

export type StorageType = string

export function storageType(value: unknown): StorageType {
  const id = typeof value === 'string' ? value : ''
  const definition = findCloudDriveDriver(id)
  if (!definition || !definition.implemented || !definition.mountable) {
    throw ApiError.badRequest('Unsupported storage type')
  }
  return id
}

export function httpUrl(value: string, label: string): void {
  if (!value) throw ApiError.badRequest(`${label} is required`)
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol')
  } catch {
    throw ApiError.badRequest(`${label} must be an http(s) URL`)
  }
}

/**
 * An address the reader's own browser will be sent to. A storage endpoint may live on a private
 * network — that is the point of a NAS — but a redirect handed to a visitor goes through the same
 * guard as every other outbound call, so a share link cannot become a scan of somebody's LAN.
 */
export function redirectUrl(value: string, label: string): void {
  if (!value) return
  const target = checkTarget(value)
  if (target.url) return
  throw ApiError.badRequest(`${label}: ${target.error}`)
}

export function storageConfig(type: StorageType, value: unknown): Record<string, unknown> {
  const config = objectValue(value)
  if (JSON.stringify(config).length > 16 * 1024) throw ApiError.badRequest('The storage configuration is too large')
  const text = (key: string) => typeof config[key] === 'string' ? config[key].trim() : ''
  if (config.capacityBytes !== undefined && config.capacityBytes !== null) {
    const capacity = Number(config.capacityBytes)
    if (!Number.isSafeInteger(capacity) || capacity < 0 || capacity > 10 * 1024 ** 4) {
      throw ApiError.badRequest('The storage capacity limit must be a byte count')
    }
    config.capacityBytes = capacity
  }
  if (text('urlProxy')) {
    httpUrl(text('urlProxy'), 'The proxy URL')
    redirectUrl(text('urlProxy'), 'The proxy URL is not a safe redirect target')
  }
  if (text('customHost')) {
    httpUrl(text('customHost'), 'The custom host')
    redirectUrl(text('customHost'), 'The custom host is not a safe redirect target')
  }
  if (type === 's3') {
    httpUrl(text('endpoint'), 'S3 endpoint')
    if (!text('bucketName')) throw ApiError.badRequest('An S3 bucket name is required')
  } else if (type === 'webdav') {
    httpUrl(text('baseUrl'), 'WebDAV base URL')
  } else if (type === 'github') {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(text('repo'))) throw ApiError.badRequest('A GitHub owner/name repository is required')
  } else if (type === 'huggingface') {
    if (!text('repo')) throw ApiError.badRequest('A Hugging Face repository is required')
    if (config.repoType !== undefined && config.repoType !== 'model' && config.repoType !== 'dataset') {
      throw ApiError.badRequest('The Hugging Face repository type must be model or dataset')
    }
  } else if (type === 'discord') {
    if (!/^\d{5,32}$/.test(text('channelId'))) throw ApiError.badRequest('A Discord channel id is required')
  } else if (type === 'telegram') {
    if (!text('chatId')) throw ApiError.badRequest('A Telegram chat id is required')
  } else if (type === '123pan') {
    const rootId = text('rootId') || '0'
    if (!/^\d{1,20}$/.test(rootId)) throw ApiError.badRequest('The 123Pan root folder id must be numeric')
    if (config.platform !== undefined && config.platform !== 'web' && config.platform !== 'android') {
      throw ApiError.badRequest('The 123Pan platform must be web or android')
    }
  } else {
    const required = STORAGE_REQUIRED_CONFIG[type]
    if (required) {
      for (const key of required) {
        if (!text(key)) throw ApiError.badRequest(`The ${key} field is required for this storage type`)
      }
    }
  }
  return config
}

/** The config fields a batch-A driver cannot work without; credentials are checked by the driver. */
const STORAGE_REQUIRED_CONFIG: Readonly<Record<string, readonly string[]>> = {
  r2: ['accountId', 'bucket'],
  azure_blob: ['endpoint', 'containerName'],
  uss: ['bucket', 'operatorName'],
  bunny_storage: ['storageZoneName'],
  seafile: ['address'],
  cloudreve_v3: ['address'],
  cloudreve_v4: ['address'],
  kodbox: ['address'],
  alist_v3: ['url'],
  openlist: ['url'],
  openlist_share: ['url', 'sid'],
  teldrive: ['url'],
  misskey: ['endpoint'],
  emby: ['url'],
  ipfs_api: ['endpoint'],
  cnb_releases: ['repo'],
  github_releases: ['repoStructure'],
  lenovonas_share: ['shareId'],
  onedrive_sharelink: ['url'],
  autoindex: ['url'],
  url_tree: ['urlStructure'],
  strm: ['paths'],
  chunk: ['remotePath'],
  crypt: ['remotePath'],
  alias: ['paths'],
}

export function cleanRootPath(value: unknown): string {
  const path = typeof value === 'string' ? value.trim().slice(0, 256) : ''
  return path.startsWith('/') ? path : '/'
}

export function cleanRemark(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 200) : ''
}

const WEBDAV_POLICIES = ['native_proxy', '302_redirect', 'use_proxy_url'] as const

export function webdavPolicy(value: unknown): string {
  if (value === undefined) return 'native_proxy'
  if (typeof value === 'string' && (WEBDAV_POLICIES as readonly string[]).includes(value)) return value
  throw ApiError.badRequest('The WebDAV policy is not supported')
}

export function cleanName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim().slice(0, 64) : ''
  if (!name) throw ApiError.badRequest('A name is required')
  return name
}
export function safeObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}
export function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}
export function credentialRecord(value: unknown): Record<string, string | number> {
  const source = objectValue(value)
  const entries = Object.entries(source)
  if (entries.length > 16) throw ApiError.badRequest('credentials holds at most 16 fields')
  const record: Record<string, string | number> = {}
  for (const [key, field] of entries) {
    if (!/^[A-Za-z][A-Za-z0-9]{0,31}$/.test(key)) throw ApiError.badRequest('credentials contains an unsupported field name')
    if (typeof field === 'string') {
      if (field.length > 8192) throw ApiError.badRequest('A credential field is too long')
      if (field.length > 0) record[key] = field
    } else if (typeof field === 'number' && Number.isFinite(field)) {
      record[key] = field
    } else {
      throw ApiError.badRequest('Credential values must be strings or numbers')
    }
  }
  return record
}
export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const number = Number(value)
  return Number.isSafeInteger(number) && number >= min && number <= max ? number : fallback
}
export async function readJson(c: Context<AppBindings>): Promise<Record<string, unknown>> {
  const body = await c.req.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw ApiError.badRequest('A JSON object is required')
  return body as Record<string, unknown>
}
