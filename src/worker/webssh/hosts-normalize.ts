/** Normalization, validation constants and row mapping for WebSSH hosts. */
import type { WebsshAuthMethod, WebsshEgressConfig, WebsshHost, WebsshHostFilters, WebsshHostIconKind, WebsshHostQuickView } from '@shared/webssh/types'
import { normalizeProviderId } from '@shared/webssh/providers'
import { ApiError } from '../lib/errors'
import { WEBSSH_PAGE_SIZE_DEFAULT, WEBSSH_PAGE_SIZE_MAX } from './store'
import { parseHostEgress } from './egress'

export interface WebsshHostRow {
  id: string
  name: string
  host: string
  port: number
  username: string
  group_id: string
  auth_method: string
  credential_id: string
  key_id: string
  encoding: string
  term_type: string
  initial_command: string
  color: string
  tags: string
  notes: string
  favorite: number
  pinned: number
  sort_order: number
  provider: string
  icon_kind: string
  icon_value: string
  icon_key: string
  egress: string
  last_connected_at: number | null
  created_at: number
  updated_at: number
}

export const WEBSSH_HOST_NAME_MAX = 80

export const WEBSSH_HOST_ADDRESS_MAX = 255

export const WEBSSH_HOST_USERNAME_MAX = 64

export const WEBSSH_HOST_TAG_MAX = 32

export const WEBSSH_HOST_TAGS_MAX = 10

export const WEBSSH_HOST_NOTES_MAX = 2000

export const WEBSSH_HOST_INITIAL_COMMAND_MAX = 512

export const WEBSSH_HOST_TERM_MAX = 32

export const  HOST_COLOR = /^#[0-9a-fA-F]{6}$/

export const  HOSTNAME_PATTERN = /^[A-Za-z0-9._:[\]-]+$/

export const  TERM_TYPE_PATTERN = /^[A-Za-z0-9._+-]+$/

export const  BATCH_CHUNK = 90

export type WebsshHostSort = 'manual' | 'name' | 'recent' | 'created' | 'provider'

export interface WebsshHostListOptions {
  query: string
  groupId: string
  quick: WebsshHostQuickView
  tag: string
  sort: WebsshHostSort
  filters: WebsshHostFilters
  page: number
  pageSize: number
}

export interface WebsshHostInput {
  name: string
  host: string
  port: number
  username: string
  groupId: string
  authMethod: WebsshAuthMethod
  credentialId: string
  keyId: string
  encoding: string
  termType: string
  initialCommand: string
  color: string
  tags: string[]
  notes: string
  favorite: boolean
  pinned: boolean
  provider: string
  iconKind: WebsshHostIconKind
  iconValue: string
  iconKey: string
  egress: WebsshEgressConfig
  sortOrder?: number
}

export function parseHostTags(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

export function toHost(row: WebsshHostRow): WebsshHost {
  return {
    id: row.id,
    name: row.name,
    host: row.host,
    port: row.port,
    username: row.username,
    groupId: row.group_id,
    authMethod: row.auth_method === 'publickey' ? 'publickey' : 'password',
    credentialId: row.credential_id,
    keyId: row.key_id,
    encoding: row.encoding,
    termType: row.term_type,
    initialCommand: row.initial_command,
    color: row.color,
    tags: parseHostTags(row.tags),
    notes: row.notes,
    favorite: row.favorite === 1,
    pinned: row.pinned === 1,
    sortOrder: row.sort_order,
    provider: row.provider || 'other',
    iconKind: (row.icon_kind === 'lucide' || row.icon_kind === 'emoji' || row.icon_kind === 'image' ? row.icon_kind : '') as WebsshHostIconKind,
    iconValue: row.icon_value,
    iconUrl: row.icon_key ? `/api/webssh/icons/${row.id}` : '',
    egress: parseHostEgress(row.egress),
    lastConnectedAt: row.last_connected_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function isValidIpv6Literal(value: string): boolean {
  if (!value.includes(':')) return false
  try {
    return new URL(`http://[${value}]`).hostname.length > 2
  } catch {
    return false
  }
}

export function normalizeHostAddress(value: unknown): string {
  if (typeof value !== 'string') throw ApiError.badRequest('Host address is required')
  const host = value.trim()
  if (!host) throw ApiError.badRequest('Host address cannot be empty')
  if (host.length > WEBSSH_HOST_ADDRESS_MAX) throw ApiError.badRequest(`Host address cannot exceed ${WEBSSH_HOST_ADDRESS_MAX} characters`)
  if (!HOSTNAME_PATTERN.test(host)) throw ApiError.badRequest('Host address may only contain letters, digits, dots, dashes, colons and brackets')
  if (host.includes('..')) throw ApiError.badRequest('Host address cannot contain consecutive dots')
  if (host.startsWith('.') || host.endsWith('.')) throw ApiError.badRequest('Host address cannot start or end with a dot')
  if (host.startsWith('[') || host.endsWith(']')) {
    if (!host.startsWith('[') || !host.endsWith(']')) {
      throw ApiError.badRequest('Bracketed IPv6 addresses must have both brackets')
    }
    if (!isValidIpv6Literal(host.slice(1, -1))) {
      throw ApiError.badRequest('Host address contains an invalid IPv6 literal')
    }
    return host
  }
  if (host.includes(':')) {
    // A colon only belongs in an IPv6 literal; `host:port` is rejected because the port has its own field.
    if (!isValidIpv6Literal(host)) {
      throw ApiError.badRequest('Host address must be a bare hostname or IPv6 address without a port')
    }
  }
  return host
}

export function normalizeHostName(value: unknown, required: boolean): string {
  if (typeof value !== 'string') {
    if (required) throw ApiError.badRequest('Host name is required')
    return ''
  }
  const name = value.trim()
  if (!name) {
    if (required) throw ApiError.badRequest('Host name cannot be empty')
    return ''
  }
  if (name.length > WEBSSH_HOST_NAME_MAX) throw ApiError.badRequest(`Host name cannot exceed ${WEBSSH_HOST_NAME_MAX} characters`)
  if (/[\u0000-\u001f\u007f]/.test(name)) throw ApiError.badRequest('Host name cannot contain control characters')
  return name
}

export function normalizeHostUsername(value: unknown): string {
  if (typeof value !== 'string') throw ApiError.badRequest('Username is required')
  const username = value.trim()
  if (!username) throw ApiError.badRequest('Username cannot be empty')
  if (username.length > WEBSSH_HOST_USERNAME_MAX) throw ApiError.badRequest(`Username cannot exceed ${WEBSSH_HOST_USERNAME_MAX} characters`)
  if (/[\s\u0000-\u001f\u007f]/.test(username)) throw ApiError.badRequest('Username cannot contain whitespace or control characters')
  return username
}

export function normalizeHostPort(value: unknown): number {
  if (value === undefined || value === null || value === '') return 22
  const port = typeof value === 'string' ? Number(value) : value
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw ApiError.badRequest('Port must be an integer between 1 and 65535')
  }
  return port
}

export function normalizeHostTags(value: unknown): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw ApiError.badRequest('Tags must be an array of strings')
  const tags: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') throw ApiError.badRequest('Tags must be an array of strings')
    const tag = item.trim()
    if (!tag) continue
    if (tag.length > WEBSSH_HOST_TAG_MAX) throw ApiError.badRequest(`A tag cannot exceed ${WEBSSH_HOST_TAG_MAX} characters`)
    if (/[\u0000-\u001f\u007f]/.test(tag)) throw ApiError.badRequest('A tag cannot contain control characters')
    if (!tags.includes(tag)) tags.push(tag)
  }
  if (tags.length > WEBSSH_HOST_TAGS_MAX) throw ApiError.badRequest(`A host cannot carry more than ${WEBSSH_HOST_TAGS_MAX} tags`)
  return tags
}

export function normalizeHostColor(value: unknown): string {
  if (value === undefined || value === null || value === '') return ''
  if (typeof value !== 'string' || !HOST_COLOR.test(value)) throw ApiError.badRequest('Host color must be a six-digit hex value')
  return value
}

export function normalizeTermType(value: unknown): string {
  if (value === undefined || value === null || value === '') return 'xterm-256color'
  if (typeof value !== 'string' || value.length > WEBSSH_HOST_TERM_MAX || !TERM_TYPE_PATTERN.test(value)) {
    throw ApiError.badRequest('Terminal type is invalid')
  }
  return value
}

export function normalizeEncoding(value: unknown): string {
  if (value === undefined || value === null || value === '') return 'utf-8'
  if (value !== 'utf-8') throw ApiError.badRequest('Only UTF-8 encoding is supported in this release')
  return 'utf-8'
}

export function normalizeInitialCommand(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw ApiError.badRequest('Initial command must be a string')
  const command = value.replace(/\r\n/g, '\n')
  if (command.length > WEBSSH_HOST_INITIAL_COMMAND_MAX) throw ApiError.badRequest(`Initial command cannot exceed ${WEBSSH_HOST_INITIAL_COMMAND_MAX} characters`)
  if (/[\u0000\u0007\u000b\u000c\u001a]/i.test(command)) throw ApiError.badRequest('Initial command cannot contain NUL or terminal control bytes')
  return command
}

export function normalizeHostNotes(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw ApiError.badRequest('Notes must be a string')
  if (value.length > WEBSSH_HOST_NOTES_MAX) throw ApiError.badRequest(`Notes cannot exceed ${WEBSSH_HOST_NOTES_MAX} characters`)
  return value
}

export function parseHostSort(value: string | undefined): WebsshHostSort {
  if (value === 'name' || value === 'recent' || value === 'created' || value === 'provider') return value
  return 'manual'
}

export function normalizeHostProvider(value: unknown, fallback?: string): string {
  if (value === undefined || value === null) return normalizeProviderId(fallback ?? '')
  return normalizeProviderId(value)
}

export function normalizeHostIconKind(value: unknown, fallback: WebsshHostIconKind = ''): WebsshHostIconKind {
  if (value === undefined || value === null || value === '') return fallback
  if (value === 'lucide' || value === 'emoji' || value === 'image') return value
  throw ApiError.badRequest('iconKind must be lucide, emoji, image or empty')
}

export function normalizeHostIconValue(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw ApiError.badRequest('iconValue must be a string')
  const icon = value.trim()
  if (icon.length > 64) throw ApiError.badRequest('iconValue cannot exceed 64 characters')
  if (/[\u0000-\u001f\u007f]/.test(icon)) throw ApiError.badRequest('iconValue cannot contain control characters')
  return icon
}

export function clampPage(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(1, Math.trunc(parsed))
}

export function clampPageSize(value: string | undefined): number {
  if (value === undefined || value.trim() === '') return WEBSSH_PAGE_SIZE_DEFAULT
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return WEBSSH_PAGE_SIZE_DEFAULT
  return Math.min(WEBSSH_PAGE_SIZE_MAX, Math.max(1, Math.trunc(parsed)))
}

export function  dateBound(value: string, endOfDay: boolean): number | null {
  if (!value) return null
  const parsed = Date.parse(`${value}T00:00:00Z`)
  if (!Number.isFinite(parsed)) return null
  return endOfDay ? parsed + 86_399_999 : parsed
}
