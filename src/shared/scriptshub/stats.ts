/**
 * The range arithmetic the statistics screen and its routes share.
 *
 * A range is one of three named windows, never an arbitrary pair of dates: the SQL and the chart
 * labels have to agree on how many buckets a window holds, and an unbounded input would turn a
 * dashboard request into a full-table scan. Event timestamps stay in UTC; the requested IANA time
 * zone is applied only when daily buckets are built, so the chart follows the reader's calendar.
 */

import type { ScriptStatsRange } from './types'

export const SCRIPT_STATS_RANGES: readonly ScriptStatsRange[] = ['7d', '30d', '365d']

export const SCRIPT_STATS_DAYS: Readonly<Record<ScriptStatsRange, number>> = {
  '7d': 7,
  '30d': 30,
  '365d': 365,
}

/** The number of days a range covers, and the only numbers the route accepts. */
export function parseScriptStatsRange(value: unknown): ScriptStatsRange {
  return typeof value === 'string' && (SCRIPT_STATS_RANGES as readonly string[]).includes(value)
    ? value as ScriptStatsRange
    : '30d'
}

/** The first instant in the window, in milliseconds. */
export function scriptStatsSince(range: ScriptStatsRange, now = Date.now()): number {
  return now - SCRIPT_STATS_DAYS[range] * 24 * 60 * 60 * 1000
}

/** The first instant in the window, in seconds, for the event table's `at` column. */
export function scriptStatsSinceSeconds(range: ScriptStatsRange, now = Date.now()): number {
  return Math.floor(scriptStatsSince(range, now) / 1000)
}

export function normalizeScriptStatsTimeZone(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return 'UTC'
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(0)
    return value
  } catch {
    return 'UTC'
  }
}

function zonedParts(instant: number, timeZone: string): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(instant))
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value)
  return { year: value('year'), month: value('month'), day: value('day') }
}

export function scriptStatsLocalDay(atSeconds: number, timeZone: string): string {
  const { year, month, day } = zonedParts(atSeconds * 1000, timeZone)
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/**
 * The zone's offset from UTC in seconds at an instant, rounded to whole seconds. SQL daily buckets
 * shift event seconds by this offset so grouping happens in the database; zones with daylight
 * saving use the offset in force at the request instant, which moves only the DST transition hour.
 */
export function scriptStatsZoneOffsetSeconds(instantMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(instantMs))
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value)
  const localAsUtc = Date.UTC(value('year'), value('month') - 1, value('day'), value('hour'), value('minute'), value('second'))
  return Math.round((localAsUtc - instantMs) / 1000)
}

export function scriptStatsDayKeys(range: ScriptStatsRange, now: number, timeZone: string): string[] {
  const { year, month, day } = zonedParts(now, timeZone)
  const cursor = Date.UTC(year, month - 1, day)
  const out: string[] = []
  for (let offset = SCRIPT_STATS_DAYS[range] - 1; offset >= 0; offset--) {
    out.push(new Date(cursor - offset * 24 * 60 * 60 * 1000).toISOString().slice(0, 10))
  }
  return out
}

/** The share of published snippets, rounded to a whole percent and guarded against a zero denominator. */
export function publishedShare(published: number, snippets: number): number {
  if (!snippets) return 0
  return Math.round((published / snippets) * 100)
}
