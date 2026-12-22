/** Shared types, constants, and helper functions. */
import type { PasswordAccount, PasswordGroup } from '@shared/tools/password/types'
import { ApiError } from '../../lib/errors'

export const STATEMENT_CHUNK = 90

export const MAX_GROUP_DEPTH = 7

export const AUDIT_RETENTION = 1000

export const MAX_ACCOUNT_PAGE = 500

export function encodeAccountCursor(sort: number, id: string): string {
  return btoa(`${sort}:${id}`)
}

export function decodeAccountCursor(raw: string): { sort: number; id: string } | null {
  try {
    const text = atob(raw)
    const separator = text.indexOf(':')
    if (separator <= 0) return null
    const sort = Number(text.slice(0, separator))
    const id = text.slice(separator + 1)
    if (!Number.isInteger(sort) || !id) return null
    return { sort, id }
  } catch {
    return null
  }
}

export const BACKUP_RETENTION = 20

export async function runBatched(db: D1Database, statements: D1PreparedStatement[]): Promise<void> {
  for (let offset = 0; offset < statements.length; offset += STATEMENT_CHUNK) {
    await db.batch(statements.slice(offset, offset + STATEMENT_CHUNK))
  }
}

export interface VaultRow {
  user_id: string
  master_hash: string
  kdf_salt: string
  created_at: number
  updated_at: number
}

export interface GroupRow {
  user_id: string
  id: string
  name: string
  parent_id: string
  icon: string
  sort: number
  created_at: number
  updated_at: number
}

export interface AccountRow {
  user_id: string
  id: string
  group_id: string
  title: string
  username: string
  password: string
  link: string
  remark: string
  totp_secret: string
  is_favorite: number
  sort: number
  created_at: number
  updated_at: number
}

export interface SettingsRow {
  user_id: string
  auto_lock_minutes: number
  verifier_cost: number
  verifier_samples: string
  verifier_measured_at: number
  updated_at: number
}

export function parseVerifierSamples(raw: string | null | undefined): Record<string, number> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return {}
    const samples: Record<string, number> = {}
    for (const [cost, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!/^\d{1,2}$/.test(cost)) continue
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) continue
      samples[cost] = Math.round(value * 10) / 10
    }
    return samples
  } catch {
    return {}
  }
}

export interface BackupRow {
  user_id: string
  id: string
  filename: string
  r2_key: string
  size: number
  type: string
  created_at: number
}

export function groupDepth(groups: PasswordGroup[], groupId: string): number {
  const byId = new Map(groups.map((group) => [group.id, group]))
  let depth = 1
  let cursor = byId.get(groupId)
  const seen = new Set<string>()
  while (cursor?.parentId) {
    if (seen.has(cursor.id)) break
    seen.add(cursor.id)
    depth += 1
    cursor = byId.get(cursor.parentId)
  }
  return byId.has(groupId) ? depth : 0
}

export function subtreeHeight(groups: PasswordGroup[], groupId: string): number {
  const children = groups.filter((group) => group.parentId === groupId)
  if (children.length === 0) return 1
  return 1 + Math.max(...children.map((child) => subtreeHeight(groups, child.id)))
}

export function toGroup(row: GroupRow): PasswordGroup {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    parentId: row.parent_id,
    icon: row.icon,
    sort: row.sort,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function toAccount(row: AccountRow): PasswordAccount {
  return {
    id: row.id,
    userId: row.user_id,
    groupId: row.group_id,
    title: row.title,
    username: row.username,
    password: row.password,
    link: row.link,
    remark: row.remark,
    totpSecret: row.totp_secret,
    isFavorite: Boolean(row.is_favorite),
    sort: row.sort,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export const RESTORE_MAX_GROUPS = 5000

export const RESTORE_MAX_ACCOUNTS = 20000

export const RESTORE_FIELD_MAX = 8000

export const RESTORE_ID_MAX = 128

export function invalidRestore(message: string): never {
  throw ApiError.badRequest(message)
}

export function requireFieldString(value: unknown, field: string, max = RESTORE_FIELD_MAX): string {
  if (typeof value !== 'string' || value.length > max) {
    invalidRestore(`${field} must be a string of at most ${max} characters`)
  }
  return value
}

export function assertRestorableBackup(data: {
  groups: PasswordGroup[]
  accounts: PasswordAccount[]
}): void {
  if (!Array.isArray(data.groups) || !Array.isArray(data.accounts)) {
    invalidRestore('Backup must contain groups and accounts arrays')
  }
  if (data.groups.length > RESTORE_MAX_GROUPS) {
    invalidRestore(`Backup has more than ${RESTORE_MAX_GROUPS} groups`)
  }
  if (data.accounts.length > RESTORE_MAX_ACCOUNTS) {
    invalidRestore(`Backup has more than ${RESTORE_MAX_ACCOUNTS} accounts`)
  }

  const groupIds = new Set<string>()
  for (const group of data.groups) {
    if (typeof group.id !== 'string' || !group.id || group.id.length > RESTORE_ID_MAX) {
      invalidRestore('Every group needs an id of at most 128 characters')
    }
    if (groupIds.has(group.id)) invalidRestore(`Duplicate group id ${group.id}`)
    groupIds.add(group.id)
    requireFieldString(group.name, `Group ${group.id} name`, 100)
    requireFieldString(group.parentId ?? '', `Group ${group.id} parentId`, RESTORE_ID_MAX)
    requireFieldString(group.icon ?? '', `Group ${group.id} icon`, 64)
    if (!Number.isFinite(group.sort)) invalidRestore(`Group ${group.id} sort must be a number`)
  }

  for (const group of data.groups) {
    if (group.parentId && !groupIds.has(group.parentId)) {
      invalidRestore(`Group ${group.id} points at a missing parent`)
    }
    if (group.parentId === group.id) invalidRestore(`Group ${group.id} is its own parent`)

    const seen = new Set<string>([group.id])
    let parentId = group.parentId
    while (parentId) {
      if (seen.has(parentId)) invalidRestore(`Group ${group.id} is part of a parent cycle`)
      seen.add(parentId)
      parentId = data.groups.find((candidate) => candidate.id === parentId)?.parentId ?? ''
    }
  }

  const accountIds = new Set<string>()
  for (const account of data.accounts) {
    if (typeof account.id !== 'string' || !account.id || account.id.length > RESTORE_ID_MAX) {
      invalidRestore('Every account needs an id of at most 128 characters')
    }
    if (accountIds.has(account.id)) invalidRestore(`Duplicate account id ${account.id}`)
    accountIds.add(account.id)
    if (!groupIds.has(account.groupId)) {
      invalidRestore(`Account ${account.id} belongs to a missing group`)
    }
    requireFieldString(account.title ?? '', `Account ${account.id} title`)
    requireFieldString(account.username ?? '', `Account ${account.id} username`)
    requireFieldString(account.password ?? '', `Account ${account.id} password`)
    requireFieldString(account.link ?? '', `Account ${account.id} link`)
    requireFieldString(account.remark ?? '', `Account ${account.id} remark`)
    requireFieldString(account.totpSecret ?? '', `Account ${account.id} totpSecret`)
    if (!Number.isFinite(account.sort)) invalidRestore(`Account ${account.id} sort must be a number`)
    if (!Number.isFinite(account.createdAt) || !Number.isFinite(account.updatedAt)) {
      invalidRestore(`Account ${account.id} timestamps must be numbers`)
    }
  }
}

