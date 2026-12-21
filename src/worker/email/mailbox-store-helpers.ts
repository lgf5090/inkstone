/** Mailbox filter parsing, matching and SQL clause helpers. */
import { EMAIL_SEARCH_LIKE_MAX_BYTES, EMAIL_SQLITE_MAX_IDS_PER_QUERY } from '@shared/email/model'
import { utf8ByteLength } from '@shared/text-utils'
import { parseEmailFilterConditions, type EmailFilterCondition, type EmailFilterMatchMode } from '@shared/email/rules'
import type { FolderRow, InboundRuleInput } from './mailbox-store-types'
export const STATS_DAY_COUNT = 7

export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`)
}

/**
 * Escapes a search term for `LIKE`, stopping at the byte ceiling the mailbox's SQLite enforces on a
 * pattern (`%term%`), so a pasted paragraph searches its prefix instead of failing the query.
 */
export function escapeLikeTerm(value: string, maxBytes = EMAIL_SEARCH_LIKE_MAX_BYTES - 2): string {
  let escaped = ''
  let bytes = 0
  for (const char of value) {
    const piece = escapeLike(char)
    const size = utf8ByteLength(piece)
    if (bytes + size > maxBytes) break
    escaped += piece
    bytes += size
  }
  return escaped
}

export function chunkIds(ids: readonly string[]): string[][] {
  const chunks: string[][] = []
  for (let offset = 0; offset < ids.length; offset += EMAIL_SQLITE_MAX_IDS_PER_QUERY) {
    chunks.push(ids.slice(offset, offset + EMAIL_SQLITE_MAX_IDS_PER_QUERY))
  }
  return chunks
}

export function pushFlagFilters(
  clauses: string[],
  bindings: unknown[],
  options: { important?: boolean; muted?: boolean; focused?: boolean; followUp?: boolean; isRead?: boolean },
  prefix = '',
): void {
  const column = (name: string): string => (prefix ? `${prefix}.${name}` : name)
  if (options.important !== undefined) {
    clauses.push(`${column('important')} = ?`)
    bindings.push(options.important ? 1 : 0)
  }
  if (options.muted !== undefined) {
    clauses.push(`${column('muted')} = ?`)
    bindings.push(options.muted ? 1 : 0)
  }
  if (options.focused !== undefined) {
    clauses.push(`${column('focused')} = ?`)
    bindings.push(options.focused ? 1 : 0)
  }
  if (options.followUp !== undefined) {
    clauses.push(options.followUp ? `${column('follow_up_at')} IS NOT NULL` : `${column('follow_up_at')} IS NULL`)
  }
  if (options.isRead !== undefined) {
    clauses.push(`${column('read')} = ?`)
    bindings.push(options.isRead ? 1 : 0)
  }
}

/**
 * A snoozed message is hidden from every ordinary view until its wake time.
 *
 * `snoozed: true` turns that around: it lists exactly the messages the wake cron
 * has not reached yet, which is what the Snoozed view reads.
 */
export function pushSnoozeFilter(
  clauses: string[],
  bindings: unknown[],
  snoozed: boolean | undefined,
  prefix = '',
): void {
  const column = (name: string): string => (prefix ? `${prefix}.${name}` : name)
  clauses.push(snoozed
    ? `${column('snoozed_until')} IS NOT NULL AND ${column('snoozed_until')} > ?`
    : `(${column('snoozed_until')} IS NULL OR ${column('snoozed_until')} <= ?)`)
  bindings.push(Date.now())
}

export interface StoredEmailFilterConditions {
  conditions: EmailFilterCondition[]
  matchMode: EmailFilterMatchMode
  stopProcessing: boolean
}

export function parseStoredEmailFilterConditions(value: unknown): StoredEmailFilterConditions | null {
  if (!value || typeof value !== 'object') return null
  const raw = Array.isArray(value) ? { conditions: value } : value as Record<string, unknown>
  const matchMode = raw.matchMode
  const stopProcessing = raw.stopProcessing
  if (matchMode !== undefined && matchMode !== 'all' && matchMode !== 'any') return null
  if (stopProcessing !== undefined && typeof stopProcessing !== 'boolean') return null
  const conditions = parseEmailFilterConditions(raw.conditions)
  if (!conditions) return null
  return {
    conditions,
    matchMode: matchMode ?? 'all',
    stopProcessing: stopProcessing ?? false,
  }
}

export function serializeEmailFilterConditions(
  conditions: readonly EmailFilterCondition[],
  matchMode: EmailFilterMatchMode = 'all',
  stopProcessing = false,
): string {
  return JSON.stringify({ conditions, matchMode, stopProcessing })
}

export function emailFilterMatches(
  conditions: readonly EmailFilterCondition[],
  matchMode: EmailFilterMatchMode,
  input: InboundRuleInput,
): boolean {
  const sender = input.sender.toLowerCase()
  const recipients = `${input.recipient} ${input.cc ?? ''} ${input.bcc ?? ''}`.toLowerCase()
  const subject = input.subject.toLowerCase()
  const matches = (condition: EmailFilterCondition): boolean => {
    let matched: boolean
    switch (condition.field) {
      case 'fromContains':
        matched = sender.includes(condition.value.toLowerCase())
        break
      case 'toContains':
        matched = recipients.includes(condition.value.toLowerCase())
        break
      case 'subjectContains':
        matched = subject.includes(condition.value.toLowerCase())
        break
      case 'hasAttachment':
        matched = input.hasAttachment === condition.value
        break
      case 'minBytes':
        matched = input.size >= condition.value
        break
    }
    return condition.negate ? !matched : matched
  }
  return matchMode === 'any' ? conditions.some(matches) : conditions.every(matches)
}

export function resolveFilterFolder(folders: readonly FolderRow[], reference: string): FolderRow | null {
  const byId = folders.find((folder) => folder.id === reference)
  if (byId) return byId
  const normalized = reference.toLowerCase()
  const named = folders.filter((folder) => folder.name.toLowerCase() === normalized)
  return named.length === 1 ? named[0]! : null
}
