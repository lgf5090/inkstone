/** Email agent view models and small formatting helpers. */
import type { EmailAccount, EmailAccountSettings, EmailFolder, EmailSignature, EmailTag, EmailVacationSettings } from '@shared/email/model'
import { normalizeEmailSignatures, normalizeEmailVacation } from '@shared/email/model'
import { type EmailFilter } from '@shared/email/rules'
import { type EmailFolderLike } from '@shared/email/folders'
import { isValidEmailTagPath, normalizeEmailTagPath } from '@shared/email/tags'
import { type EmailTemplate } from '@shared/email/templates'
import { type EmailSavedSearch } from '@shared/email/searches'
import { LIMITS } from '@shared/constants'
import { organizerColorOrNull } from '@shared/organizer-colors'
import { ApiError } from '../lib/errors'
import { readAccountSettings, toEmailAccount, type EmailAccountRow } from './account-store'
import type { EmailFilterRecord, EmailSavedSearchRow, EmailTemplateRow, FolderRow, TagRow } from './mailbox-store'
import { RESERVED_FOLDER_NAMES } from './email-agent-types'
export function folderDto(row: FolderRow): EmailFolder {
  return {
    id: row.id,
    name: row.name,
    isDeletable: Boolean(row.is_deletable),
    unreadCount: Number(row.unread_count ?? 0),
    totalCount: Number(row.total_count ?? 0),
    parentId: row.parent_id ?? null,
    color: row.color ?? null,
    sortOrder: Number(row.sort_order ?? 0),
  }
}

export function tagDto(row: TagRow): EmailTag {
  return {
    id: row.id,
    name: row.name,
    color: row.color ?? null,
    count: Number(row.count ?? 0),
  }
}

export function filterDto(row: EmailFilterRecord): EmailFilter {
  return {
    id: row.id,
    name: row.name,
    enabled: row.enabled,
    sortOrder: row.sortOrder,
    matchMode: row.matchMode,
    conditions: row.conditions,
    actions: row.actions,
    stopProcessing: row.stopProcessing,
    createdAt: new Date(row.createdAt).toISOString(),
  }
}

export function templateDto(row: EmailTemplateRow): EmailTemplate {
  return {
    id: row.id,
    name: row.name,
    subject: row.subject,
    body: row.body,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  }
}

export function savedSearchDto(row: EmailSavedSearchRow): EmailSavedSearch {
  return {
    id: row.id,
    name: row.name,
    query: row.query,
    createdAt: new Date(row.created_at).toISOString(),
  }
}

export function accountView(row: EmailAccountRow): EmailAccount {
  return toEmailAccount(row)
}

export function folderRefs(folders: readonly FolderRow[]): EmailFolderLike[] {
  return folders.map((folder) => ({
    id: folder.id,
    name: folder.name,
    parentId: folder.parent_id ?? null,
    sortOrder: Number(folder.sort_order ?? 0),
  }))
}

export function matchFolder(folders: readonly FolderRow[], value: string): FolderRow | null {
  const wanted = value.trim()
  if (!wanted) return null
  const byId = folders.find((folder) => folder.id === wanted)
  if (byId) return byId
  const named = folders.filter((folder) => folder.name.toLowerCase() === wanted.toLowerCase())
  return named.length === 1 ? named[0]! : null
}

export function readFolderName(value: unknown): string {
  if (typeof value !== 'string') throw ApiError.badRequest('A folder name is required')
  const name = value.trim()
  if (!name) throw ApiError.badRequest('A folder name is required')
  if (name.length > LIMITS.folderNameMaxLength) throw ApiError.badRequest('The folder name is too long')
  if (/[\u0000-\u001f\u007f/\\]/.test(name)) throw ApiError.badRequest('The folder name contains invalid characters')
  if (RESERVED_FOLDER_NAMES.has(name.toLowerCase())) throw new ApiError(400, 'email_folder_reserved', 'That folder name is reserved')
  return name
}

export function readColor(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  const color = organizerColorOrNull(value)
  if (!color) throw ApiError.badRequest('The color is not valid')
  return color
}

export function readTagPath(value: unknown): string {
  if (typeof value !== 'string') throw ApiError.badRequest('A tag name is required')
  const path = normalizeEmailTagPath(value)
  if (!isValidEmailTagPath(path)) throw ApiError.badRequest('The tag name is not valid')
  return path
}

export function isoOrNull(value: number | null | undefined): string | null {
  return value === null || value === undefined ? null : new Date(value).toISOString()
}

export function signatureView(settings: EmailAccountSettings): { signatures: EmailSignature[]; defaultId: string | null } {
  return normalizeEmailSignatures(settings)
}

export function vacationView(settings: EmailAccountSettings): EmailVacationSettings {
  return normalizeEmailVacation(settings)
}

export function settingsView(account: EmailAccountRow) {
  const settings = readAccountSettings(account.settings)
  const signatures = signatureView(settings)
  const vacation = vacationView(settings)
  return {
    accountId: account.id,
    address: account.address,
    displayName: account.display_name,
    autoDraft: settings.autoDraft ?? true,
    focusedInbox: settings.focusedInbox !== false,
    agentSystemPrompt: settings.agentSystemPrompt ?? '',
    signatures: signatures.signatures,
    defaultSignatureId: signatures.defaultId,
    vacation: {
      ...vacation,
      start: isoOrNull(vacation.start),
      end: isoOrNull(vacation.end),
    },
  }
}

export function timestamp(value: unknown, field: string): number | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) throw ApiError.badRequest(`The ${field} is not valid`)
    return Math.trunc(value)
  }
  if (typeof value !== 'string') throw ApiError.badRequest(`The ${field} is not valid`)
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed) || parsed < 0) throw ApiError.badRequest(`The ${field} is not valid`)
  return parsed
}

export function bareAddress(value: string): string {
  const match = /<([^<>]+)>/.exec(value)
  return (match?.[1] ?? value).trim()
}

export function readableTime(at: number, timezone?: string, locale?: string): string {
  try {
    return new Intl.DateTimeFormat(locale || 'en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: timezone || 'UTC',
    }).format(new Date(at))
  } catch {
    return new Date(at).toISOString()
  }
}
