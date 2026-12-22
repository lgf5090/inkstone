import type { EmailMatchFocusFilter, EmailMatchReadFilter, EmailMatchScope } from '@shared/email/model'
import { parseEmailSearchQuery } from '@shared/email/search'
import { ApiError } from '../lib/errors'
import type { ListOptions, SearchOptions } from './mailbox-store-types'

const READ_FILTERS: readonly EmailMatchReadFilter[] = ['all', 'unread', 'read']
const FOCUS_FILTERS: readonly EmailMatchFocusFilter[] = ['all', 'focused', 'other']

function readFilter<T extends string>(value: unknown, allowed: readonly T[], name: string): T | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw ApiError.badRequest(`The ${name} filter is not supported`)
  }
  return value as T
}

export function readEmailMatchScope(value: unknown): EmailMatchScope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw ApiError.badRequest('A selection scope is required')
  }
  const input = value as Record<string, unknown>
  if (input.mode === 'search') {
    if (typeof input.query !== 'string') throw ApiError.badRequest('A search query is required')
    if (input.query.length > 4000) throw ApiError.badRequest('The search query is too long')
    return { mode: 'search', query: input.query }
  }
  if (input.mode !== 'folder') throw ApiError.badRequest('The selection mode is not supported')
  if (typeof input.folderId !== 'string' || !input.folderId.trim()) {
    throw ApiError.badRequest('A folder is required for a folder selection')
  }
  if (input.threaded !== undefined && typeof input.threaded !== 'boolean') {
    throw ApiError.badRequest('The threaded flag must be a boolean')
  }
  return {
    mode: 'folder',
    folderId: input.folderId,
    readFilter: readFilter(input.readFilter, READ_FILTERS, 'read'),
    focusFilter: readFilter(input.focusFilter, FOCUS_FILTERS, 'focus'),
    threaded: input.threaded === true,
  }
}

export function folderMatchOptions(scope: EmailMatchScope, folderId: string): { options: ListOptions; grouped: boolean } {
  const isRead = scope.readFilter === 'read' ? true : scope.readFilter === 'unread' ? false : undefined
  const focused = scope.focusFilter === 'focused' ? true : scope.focusFilter === 'other' ? false : undefined
  const filtered = isRead !== undefined || focused !== undefined
  return {
    options: { folder: folderId, isRead, focused, page: 1, limit: 100 },
    grouped: scope.threaded === true && !filtered,
  }
}

export function searchMatchOptions(scope: EmailMatchScope, timeZone = 'UTC'): SearchOptions {
  const parsed = parseEmailSearchQuery(scope.query ?? '', timeZone)
  const date = (value: string | undefined): number | undefined => {
    if (!value) return undefined
    const parsedDate = Date.parse(value)
    return Number.isFinite(parsedDate) ? parsedDate : undefined
  }
  return {
    query: parsed.query || undefined,
    folder: parsed.folder,
    tag: parsed.tag,
    from: parsed.from,
    to: parsed.to,
    cc: parsed.cc,
    subject: parsed.subject,
    dateStart: date(parsed.dateStart),
    dateEnd: date(parsed.dateEnd),
    isRead: parsed.isRead,
    isStarred: parsed.isStarred,
    important: parsed.important,
    muted: parsed.muted,
    focused: parsed.focused,
    followUp: parsed.followUp,
    snoozed: parsed.snoozed,
    hasAttachment: parsed.hasAttachment,
    exclude: parsed.exclude,
    page: 1,
    limit: 100,
  }
}