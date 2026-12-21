import {
  isCountdownDate,
  isCountdownRepeat,
  MAX_COUNTDOWN_NOTE,
  MAX_COUNTDOWN_TITLE,
  type CountdownRepeat,
} from '@shared/calendar/countdown'
import {
  CALENDAR_RANGE_MAX_MS,
  MAX_CALENDAR_IDS_PER_QUERY,
  MAX_EVENTS_PER_BATCH,
} from '@shared/calendar/model'
import { ApiError } from '../lib/errors'
import type { CountdownPatch } from './countdowns'
import {
  booleanValue,
  CONTROL_CHARS,
  parseEntityId,
  requireRecord,
} from './validation-core'

export interface ParsedRange {
  fromMs: number
  toMs: number
}

function instant(raw: string | undefined, field: string): number {
  if (raw === undefined || !raw.trim()) throw ApiError.badRequest(`${field} is required`)
  const text = raw.trim()
  const value = /^-?\d+(?:\.\d+)?$/.test(text) ? Number(text) : Date.parse(text)
  if (!Number.isFinite(value)) throw ApiError.badRequest(`${field} is not a date or an epoch instant`)
  return Math.trunc(value)
}

/** A range of at most two years, with both ends given as epoch milliseconds or ISO instants. */
export function parseRange(from: string | undefined, to: string | undefined): ParsedRange {
  const fromMs = instant(from, 'from')
  const toMs = instant(to, 'to')
  if (fromMs >= toMs) throw ApiError.badRequest('from must be before to')
  if (toMs - fromMs > CALENDAR_RANGE_MAX_MS) {
    throw ApiError.badRequest('The range may not span more than two years')
  }
  return { fromMs, toMs }
}

/** The `calendarIds` query parameter: a comma-separated list of entity ids, or nothing. */
export function parseCalendarIdList(raw: string | undefined): string[] | undefined {
  if (raw === undefined || !raw.trim()) return undefined
  const ids: string[] = []
  for (const part of raw.split(',')) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const id = parseEntityId(trimmed, 'calendarIds')
    if (!ids.includes(id)) ids.push(id)
  }
  if (ids.length === 0) return undefined
  if (ids.length > MAX_CALENDAR_IDS_PER_QUERY) throw ApiError.badRequest('Too many calendars named')
  return ids
}

export function parseReorder(value: unknown): string[] {
  const record = requireRecord(value, 'order')
  if (!Array.isArray(record.ids)) throw ApiError.badRequest('ids must be an array')
  if (record.ids.length === 0) throw ApiError.badRequest('ids may not be empty')
  if (record.ids.length > MAX_EVENTS_PER_BATCH) throw ApiError.badRequest('ids is too long')
  const ids = record.ids.map((id) => parseEntityId(id, 'ids'))
  if (new Set(ids).size !== ids.length) throw ApiError.badRequest('ids must not repeat')
  return ids
}

/** A revision query parameter, or null when the caller did not send one. */
export function parseRevQuery(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === '') return null
  const value = Number(raw)
  if (!Number.isInteger(value) || value < 1) throw ApiError.badRequest('rev must be a positive integer')
  return value
}

const COLOR_HEX = /^#[0-9a-fA-F]{6}$/

function optionalColor(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw ApiError.badRequest('color must be text')
  if (!value.trim()) return ''
  if (!COLOR_HEX.test(value)) throw ApiError.badRequest('color must be #rrggbb')
  return value
}

function countdownTitle(value: unknown): string {
  if (typeof value !== 'string') throw ApiError.badRequest('title must be text')
  const title = value.trim()
  if (!title) throw ApiError.badRequest('title is required')
  if (title.length > MAX_COUNTDOWN_TITLE) {
    throw ApiError.badRequest(`title is longer than ${MAX_COUNTDOWN_TITLE} characters`)
  }
  if (CONTROL_CHARS.test(title)) throw ApiError.badRequest('title must not contain control characters')
  return title
}

function countdownNote(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw ApiError.badRequest('note must be text')
  if (value.length > MAX_COUNTDOWN_NOTE) {
    throw ApiError.badRequest(`note is longer than ${MAX_COUNTDOWN_NOTE} characters`)
  }
  if (value.includes('\u0000')) throw ApiError.badRequest('note must not contain NUL characters')
  return value
}

function countdownRepeat(value: unknown): CountdownRepeat {
  if (value === undefined || value === null) return 'none'
  if (isCountdownRepeat(value)) return value
  throw ApiError.badRequest('repeat must be none, yearly or lunar')
}

/**
 * One countdown as a create request.
 *
 * The date is the reader's own calendar day, and only the shape is checked here: whether that lunar
 * day exists is a property of the table, which the store answers when it resolves the repeat.
 */
export function parseCountdownInput(value: unknown): CountdownWriteInput {
  const record = requireRecord(value, 'countdown')
  const id = record.id === undefined ? undefined : parseEntityId(record.id, 'id')
  if (!isCountdownDate(record.date)) throw ApiError.badRequest('date must be a YYYY-MM-DD day that exists')
  return {
    ...(id ? { id } : {}),
    title: countdownTitle(record.title),
    date: record.date,
    repeat: countdownRepeat(record.repeat),
    note: countdownNote(record.note),
    color: optionalColor(record.color),
    pinned: record.pinned === undefined ? false : booleanValue(record.pinned, 'pinned'),
  }
}

export interface CountdownWriteInput extends CountdownWriteBase {
  id?: string
}

interface CountdownWriteBase {
  title: string
  date: string
  repeat: CountdownRepeat
  note: string
  color: string
  pinned: boolean
}

/** A partial countdown write; every absent field means "leave it as it is". */
export function parseCountdownPatch(value: unknown): CountdownPatch {
  const record = requireRecord(value, 'countdown')
  const rev = record.rev
  if (typeof rev !== 'number' || !Number.isInteger(rev) || rev < 1) {
    throw ApiError.badRequest('rev must be a positive integer')
  }
  const patch: CountdownPatch = { rev }
  if (record.title !== undefined) patch.title = countdownTitle(record.title)
  if (record.date !== undefined) {
    if (!isCountdownDate(record.date)) throw ApiError.badRequest('date must be a YYYY-MM-DD day that exists')
    patch.date = record.date
  }
  if (record.repeat !== undefined) patch.repeat = countdownRepeat(record.repeat)
  if (record.note !== undefined) patch.note = countdownNote(record.note)
  if (record.color !== undefined) patch.color = optionalColor(record.color)
  if (record.pinned !== undefined) patch.pinned = booleanValue(record.pinned, 'pinned')
  return patch
}
