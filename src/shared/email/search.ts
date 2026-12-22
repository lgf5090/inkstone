import { dayBounds, localDate } from '../assistant-time'
import { isValidTimeZone } from '../time-zone'
import type { EmailSearchExclusion, EmailSearchQuery } from './model'

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/
const OPERATOR_PREFIX_RE = /^(from|to|cc|subject|in|is|has|tag|before|after):/i
const STRING_EXCLUSION_FIELDS = new Set(['from', 'to', 'cc', 'subject', 'folder', 'tag'])
const BOOLEAN_EXCLUSION_FIELDS = new Set([
  'isRead', 'isStarred', 'important', 'muted', 'focused', 'followUp', 'snoozed', 'hasAttachment',
])
const DATE_EXCLUSION_FIELDS = new Set(['dateStart', 'dateEnd'])
/** How many negated operators one query may carry, matching the free-text term budget. */
export const EMAIL_SEARCH_MAX_EXCLUSIONS = 32
const MAX_EXCLUSION_VALUE_LENGTH = 500

export function normalizeEmailTimeZone(timeZone: string | undefined): string {
  return timeZone && isValidTimeZone(timeZone) ? timeZone : 'UTC'
}

/** Inclusive start and exclusive end instants (epoch ms) of one calendar day in the account's zone. */
export function emailDayBounds(day: string, timeZone = 'UTC'): { start: number; end: number } | null {
  return dayBounds(day, normalizeEmailTimeZone(timeZone))
}

/** The calendar year an instant falls in for the account's zone. */
export function emailLocalYear(instant: number, timeZone = 'UTC'): number {
  return Number(localDate(instant, normalizeEmailTimeZone(timeZone)).slice(0, 4))
}

/** How many words one query may AND together, so a pasted paragraph cannot build a huge WHERE. */
export const EMAIL_SEARCH_MAX_TERMS = 8

export interface EmailSearchTerm {
  text: string
  negated: boolean
}

/**
 * Splits free text into the words a search has to match, keeping `"quoted phrases"` whole and
 * reading a leading `-` as "must not contain". Quoted phrases may themselves be negated.
 */
export function parseEmailSearchTerms(input: string, maxTerms = EMAIL_SEARCH_MAX_TERMS): EmailSearchTerm[] {
  const terms: EmailSearchTerm[] = []
  let index = 0
  while (index < input.length && terms.length < maxTerms) {
    const char = input[index]!
    if (/\s/.test(char)) {
      index += 1
      continue
    }
    let negated = false
    if (char === '-' && index + 1 < input.length && !/\s/.test(input[index + 1]!)) {
      negated = true
      index += 1
    }
    if (input[index] === '"') {
      const close = input.indexOf('"', index + 1)
      const end = close === -1 ? input.length : close
      const phrase = input.slice(index + 1, end).trim()
      if (phrase) terms.push({ text: phrase, negated })
      index = close === -1 ? input.length : close + 1
      continue
    }
    let end = index
    while (end < input.length && !/\s/.test(input[end]!)) end += 1
    const word = input.slice(index, end)
    if (word) terms.push({ text: word, negated })
    index = end
  }
  return terms
}

function normalizeDate(value: string, timeZone: string): string | undefined {
  const trimmed = value.trim()
  if (DATE_ONLY_RE.test(trimmed)) {
    const bounds = emailDayBounds(trimmed, timeZone)
    return bounds ? new Date(bounds.start).toISOString() : undefined
  }
  try {
    const date = new Date(trimmed)
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
  } catch {
    return undefined
  }
}

function operatorAt(input: string, index: number): { op: string; value: string; end: number } | null {
  const prefix = OPERATOR_PREFIX_RE.exec(input.slice(index))
  if (!prefix) return null
  const valueStart = index + prefix[0].length
  let value: string
  let end: number
  if (input[valueStart] === '"') {
    const close = input.indexOf('"', valueStart + 1)
    const stop = close === -1 ? input.length : close
    value = input.slice(valueStart + 1, stop)
    end = close === -1 ? input.length : close + 1
  } else {
    end = valueStart
    while (end < input.length && !/\s/.test(input[end]!)) end += 1
    value = input.slice(valueStart, end)
  }
  if (!value) return null
  return { op: prefix[1]!.toLowerCase(), value, end }
}

function freeTokenEnd(input: string, start: number): number {
  let cursor = start
  if (input[cursor] === '-' && input[cursor + 1] === '"') cursor += 1
  if (input[cursor] === '"') {
    const close = input.indexOf('"', cursor + 1)
    return close === -1 ? input.length : close + 1
  }
  while (cursor < input.length && !/\s/.test(input[cursor]!)) cursor += 1
  return cursor
}

function exclusionFor(op: string, value: string, zone: string): EmailSearchExclusion[] {
  switch (op) {
    case 'from':
    case 'to':
    case 'cc':
    case 'subject':
    case 'tag':
      return [{ field: op, value }]
    case 'in':
      return [{ field: 'folder', value: value.toLowerCase() }]
    case 'is':
      switch (value.toLowerCase()) {
        case 'unread': return [{ field: 'isRead', value: true }]
        case 'read': return [{ field: 'isRead', value: false }]
        case 'starred': return [{ field: 'isStarred', value: false }]
        case 'unstarred': return [{ field: 'isStarred', value: true }]
        case 'important': return [{ field: 'important', value: false }]
        case 'muted': return [{ field: 'muted', value: false }]
        case 'followup': return [{ field: 'followUp', value: false }]
        case 'snoozed': return [{ field: 'snoozed', value: false }]
        case 'focused': return [{ field: 'focused', value: false }]
        case 'other': return [{ field: 'focused', value: true }]
        default: return []
      }
    case 'has':
      return value.toLowerCase() === 'attachment' ? [{ field: 'hasAttachment', value: false }] : []
    case 'before': {
      const date = normalizeDate(value, zone)
      return date ? [{ field: 'dateStart', value: date }] : []
    }
    case 'after': {
      const date = normalizeDate(value, zone)
      return date ? [{ field: 'dateEnd', value: date }] : []
    }
    default:
      return []
  }
}

/** Validates and normalizes the JSON `exclude` parameter produced by `emailSearchParams`. */
export function parseEmailSearchExclusions(raw: unknown): EmailSearchExclusion[] | undefined {
  let value = raw
  if (typeof raw === 'string') {
    if (!raw) return undefined
    try {
      value = JSON.parse(raw)
    } catch {
      return undefined
    }
  }
  if (!Array.isArray(value) || value.length > EMAIL_SEARCH_MAX_EXCLUSIONS) return undefined
  const exclusions: EmailSearchExclusion[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return undefined
    const { field, value: entryValue } = entry as { field?: unknown; value?: unknown }
    if (typeof field !== 'string') return undefined
    if (STRING_EXCLUSION_FIELDS.has(field)) {
      if (typeof entryValue !== 'string' || !entryValue || entryValue.length > MAX_EXCLUSION_VALUE_LENGTH) return undefined
      exclusions.push({ field, value: entryValue } as EmailSearchExclusion)
    } else if (BOOLEAN_EXCLUSION_FIELDS.has(field)) {
      if (typeof entryValue !== 'boolean') return undefined
      exclusions.push({ field, value: entryValue } as EmailSearchExclusion)
    } else if (DATE_EXCLUSION_FIELDS.has(field)) {
      if (typeof entryValue !== 'string' || entryValue.length > MAX_EXCLUSION_VALUE_LENGTH) return undefined
      const parsed = Date.parse(entryValue)
      if (!Number.isFinite(parsed)) return undefined
      exclusions.push({ field, value: new Date(parsed).toISOString() } as EmailSearchExclusion)
    } else {
      return undefined
    }
  }
  return exclusions
}

export function parseEmailSearchQuery(input: string, timeZone = 'UTC'): EmailSearchQuery {
  const zone = normalizeEmailTimeZone(timeZone)
  const result: EmailSearchQuery = { query: '' }
  const exclusions: EmailSearchExclusion[] = []
  const addExclusions = (entries: EmailSearchExclusion[]): void => {
    for (const entry of entries) {
      if (exclusions.length >= EMAIL_SEARCH_MAX_EXCLUSIONS) return
      exclusions.push(entry)
    }
  }
  const applyOperator = (op: string, value: string, negated: boolean): void => {
    if (negated) {
      addExclusions(exclusionFor(op, value, zone))
      return
    }
    switch (op) {
      case 'from':
        result.from = value
        break
      case 'to':
        result.to = value
        break
      case 'cc':
        result.cc = value
        break
      case 'subject':
        result.subject = value
        break
      case 'in':
        result.folder = value.toLowerCase()
        break
      case 'is':
        switch (value.toLowerCase()) {
          case 'unread':
            result.isRead = false
            break
          case 'read':
            result.isRead = true
            break
          case 'starred':
            result.isStarred = true
            break
          case 'unstarred':
            result.isStarred = false
            break
          case 'important':
            result.important = true
            break
          case 'muted':
            result.muted = true
            break
          case 'followup':
            result.followUp = true
            break
          case 'snoozed':
            result.snoozed = true
            break
          case 'focused':
            result.focused = true
            break
          case 'other':
            result.focused = false
            break
        }
        break
      case 'has':
        if (value.toLowerCase() === 'attachment') result.hasAttachment = true
        break
      case 'tag':
        result.tag = value
        break
      case 'before':
        result.dateEnd = normalizeDate(value, zone)
        break
      case 'after':
        result.dateStart = normalizeDate(value, zone)
        break
    }
  }
  const freeText: string[] = []
  let index = 0
  while (index < input.length) {
    while (index < input.length && /\s/.test(input[index]!)) index += 1
    if (index >= input.length) break
    if (input[index] === '-' && index + 1 < input.length && !/\s/.test(input[index + 1]!)) {
      const negatedOperator = operatorAt(input, index + 1)
      if (negatedOperator) {
        applyOperator(negatedOperator.op, negatedOperator.value, true)
        index = negatedOperator.end
        continue
      }
    }
    const operator = operatorAt(input, index)
    if (operator) {
      applyOperator(operator.op, operator.value, false)
      index = operator.end
      continue
    }
    const end = freeTokenEnd(input, index)
    freeText.push(input.slice(index, end))
    index = end
  }
  result.query = freeText.join(' ').replace(/\s+/g, ' ').trim()
  if (exclusions.length > 0) result.exclude = exclusions
  return result
}

export function emailSearchParams(query: EmailSearchQuery): Record<string, string> {
  const params: Record<string, string> = {}
  if (query.query) params.query = query.query
  if (query.from) params.from = query.from
  if (query.to) params.to = query.to
  if (query.cc) params.cc = query.cc
  if (query.subject) params.subject = query.subject
  if (query.folder) params.folder = query.folder
  if (query.isRead !== undefined) params.is_read = String(query.isRead)
  if (query.isStarred !== undefined) params.is_starred = String(query.isStarred)
  if (query.important !== undefined) params.is_important = String(query.important)
  if (query.muted !== undefined) params.is_muted = String(query.muted)
  if (query.followUp !== undefined) params.is_followup = String(query.followUp)
  if (query.snoozed !== undefined) params.is_snoozed = String(query.snoozed)
  if (query.focused !== undefined) params.is_focused = String(query.focused)
  if (query.hasAttachment) params.has_attachment = 'true'
  if (query.tag) params.tag = query.tag
  if (query.dateStart) params.date_start = query.dateStart
  if (query.dateEnd) params.date_end = query.dateEnd
  if (query.exclude?.length) params.exclude = JSON.stringify(query.exclude)
  return params
}
