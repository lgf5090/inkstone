/** Recurrence rule contracts and next-occurrence calculation helpers. */
import { daysInMonth, getZonedParts, zonedTimeToUtc } from '../assistant-schedule'
import { holidayDay } from '../calendar/holidays'
import { LUNAR_RANGE_END, leapDays, lunar2solar, monthDays, solar2lunar } from '../subscriptions/lunar'
export const REPEAT_FREQUENCIES = ['daily', 'workday', 'weekly', 'monthly', 'yearly', 'lunar'] as const

export type RepeatFrequency = (typeof REPEAT_FREQUENCIES)[number]

/**
 * How often a task comes back.
 *
 * `interval` is in units of `freq` — every 2 weeks is `{ freq: 'weekly', interval: 2 }` — and the
 * next occurrence is counted from the due date rather than from the moment the reader ticked it,
 * so finishing a weekly report on Thursday does not move it to Thursday for good.
 *
 * `weekdays` narrows a weekly rhythm to the days named — `[1, 3, 5]` is every Monday, Wednesday and
 * Friday — and is only read when `freq` is weekly. `monthlyMode` chooses which day a monthly rhythm
 * lands on: the due date's own day (`day`, the default), the last day of the month, or the same
 * nth weekday the due date sits on.
 *
 * The rest of the fields describe the *series* rather than the rhythm, and they all live in this one
 * JSON column on purpose: a series needs a little state (how many occurrences it has produced, which
 * days the reader let go), and giving it a table would mean a migration, a second place where a task
 * is copied, and a new way for the two to disagree. The rule rides with the row and is copied with it,
 * so the counter moves on exactly when the next occurrence is created and nowhere else.
 */
export interface RepeatRule {
  freq: RepeatFrequency
  interval: number
  /** Weekly only: 0 = Sunday … 6 = Saturday, ascending and deduplicated. */
  weekdays?: number[]
  /** Monthly only: which day of the month the next occurrence lands on. */
  monthlyMode?: RepeatMonthlyMode
  /**
   * The last instant this series may produce an occurrence for.
   *
   * An instant rather than a day because the ceiling has to be compared with the same clock the
   * occurrence is computed on; a day would need a zone to become comparable and the zone is the
   * account's, not the rule's.
   */
  untilAt?: number | null
  /**
   * How many occurrences the series produces in total, the row being finished counted as one of them.
   *
   * Read together with {@link produced}; a rule written before either field existed counts the row it
   * sits on as the first occurrence, which is the only reading that does not silently restart a
   * series the reader has already run three times.
   */
  count?: number | null
  /** How many occurrences this series has created, this row included. Maintained by the advance. */
  produced?: number
  /**
   * Count the next occurrence from the day the reader finished rather than from the old due date.
   *
   * Off by default, and the default is the whole point: finishing Thursday's report on Friday morning
   * should put the next one on next Thursday, not permanently move the rhythm onto Fridays.
   */
  fromCompletionDate?: boolean
  /** Stop producing occurrences without deleting the series or losing its place. */
  paused?: boolean
  /**
   * Days (`YYYY-MM-DD`, the reader's own) this series steps over without landing on.
   *
   * One missed week can be let go without pausing the whole rhythm, which is what a pause would
   * wrongly promise: the series would stay stopped until somebody remembered to start it again.
   */
  excludedDays?: string[]
}

export const REPEAT_MONTHLY_MODES = ['day', 'lastDay', 'nthWeekday'] as const

export type RepeatMonthlyMode = (typeof REPEAT_MONTHLY_MODES)[number]

export const MIN_REPEAT_INTERVAL = 1

export const MAX_REPEAT_INTERVAL = 99

/**
 * How many occurrences a bounded series may ask for.
 *
 * The same ceiling covers the counter that reads it: a series can never produce more than it was
 * allowed to ask for, so one bound keeps a hand-edited rule from outgrowing the field that limits it.
 */
export const MIN_REPEAT_COUNT = 1

export const MAX_REPEAT_COUNT = 999

/**
 * How many days a series may step over.
 *
 * Exceptions are the odd missed week, not a calendar: at this length the list is a second rhythm, and
 * one that the rule's own frequency no longer describes.
 */
export const MAX_REPEAT_EXCLUDED_DAYS = 60

/**
 * The furthest day a series may promise to end on.
 *
 * A ceiling rather than a sanity check: `Date` accepts any number below 8.64e15, so a hand-edited
 * rule could name a date the calendar itself cannot render, and the advance that compares against it
 * would compute an occurrence out of nothing. Year 9999 is further out than any rhythm a reader sets.
 */
export const MAX_REPEAT_UNTIL_MS = Date.UTC(9999, 11, 31, 23, 59, 59)

export function isRepeatFrequency(value: unknown): value is RepeatFrequency {
  return typeof value === 'string' && (REPEAT_FREQUENCIES as readonly string[]).includes(value)
}

export function isRepeatMonthlyMode(value: unknown): value is RepeatMonthlyMode {
  return typeof value === 'string' && (REPEAT_MONTHLY_MODES as readonly string[]).includes(value)
}

/**
 * The weekdays a weekly rule names, or null when the list is not one this app wrote.
 *
 * A day outside 0–6 or a value that is not a whole number makes the list unreadable rather than being
 * dropped: silently losing one of "every Monday and Friday" leaves a rule the reader never asked for.
 * Duplicates are one day, and the order is the week's, so two devices that store the same set agree.
 */
export function normalizeWeekdays(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null
  const days = new Set<number>()
  for (const entry of value) {
    if (typeof entry !== 'number' || !Number.isInteger(entry) || entry < 0 || entry > 6) return null
    days.add(entry)
  }
  return [...days].sort((a, b) => a - b)
}

/**
 * The series fields, gated before they are read.
 *
 * Each guard accepts an absent field and refuses a shape this app could not have written — the same
 * trade the weekday list makes. Dropping a malformed ceiling would be the quiet answer, and a series
 * that runs past the day the reader said it ends is a rule they never asked for; refusing it instead
 * costs a rhythm the reader did write, so the wrongness has to be loud, which on the write side it is
 * (the route answers 400) and on the read side it is not (the row stops repeating) — which is why the
 * only writer of these fields is this app's own editor and store.
 */
export function isRepeatNumberField(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'number' && Number.isInteger(value))
}

export function isRepeatBooleanField(value: unknown): boolean {
  return value === undefined || value === null || typeof value === 'boolean'
}

export const REPEAT_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/

export function isRepeatExcludedDays(value: unknown): boolean {
  if (value === undefined || value === null) return true
  if (!Array.isArray(value) || value.length > MAX_REPEAT_EXCLUDED_DAYS) return false
  return value.every((day) => typeof day === 'string' && REPEAT_DAY_PATTERN.test(day))
}

/**
 * Reads a stored repeat rule.
 *
 * Returns null rather than throwing: a row written by an older build, or by a hand-edited backup,
 * must not take the whole listing down with it. An unknown shape simply means "does not repeat".
 * A modifier that does not belong to the rule's frequency is left out instead of refusing the rule:
 * an extra field is not a reason to forget the rhythm the reader did write.
 *
 * Every field of the rule is read here, including the one only the server writes (`produced`).
 * This function is the only way a stored rule becomes a value again — the row decoders, the sync
 * merge and the backup import all go through it — so a field left out would not merely be hidden:
 * the counter would reset on the next read, and a bounded series would restart instead of ending.
 * Absent and cleared are read as the same answer, because a rule that names no limit has none.
 */
export function parseRepeatRule(value: unknown): RepeatRule | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  if (!isRepeatFrequency(raw.freq)) return null
  const interval = typeof raw.interval === 'number' && Number.isFinite(raw.interval)
    ? Math.trunc(raw.interval)
    : 1
  if (interval < MIN_REPEAT_INTERVAL || interval > MAX_REPEAT_INTERVAL) return null
  if (raw.weekdays !== undefined && normalizeWeekdays(raw.weekdays) === null) return null
  if (raw.monthlyMode !== undefined && !isRepeatMonthlyMode(raw.monthlyMode)) return null
  if (!isRepeatNumberField(raw.untilAt) || !isRepeatNumberField(raw.count) || !isRepeatNumberField(raw.produced)) return null
  if (!isRepeatBooleanField(raw.paused) || !isRepeatBooleanField(raw.fromCompletionDate)) return null
  if (!isRepeatExcludedDays(raw.excludedDays)) return null
  const untilAt = typeof raw.untilAt === 'number' ? raw.untilAt : null
  const count = typeof raw.count === 'number' ? raw.count : null
  const produced = typeof raw.produced === 'number' ? raw.produced : null
  if (untilAt !== null && (untilAt <= 0 || untilAt > MAX_REPEAT_UNTIL_MS)) return null
  if (count !== null && (count < MIN_REPEAT_COUNT || count > MAX_REPEAT_COUNT)) return null
  if (produced !== null && (produced < 0 || produced > MAX_REPEAT_COUNT)) return null
  const rule: RepeatRule = { freq: raw.freq, interval }
  if (raw.freq === 'weekly') {
    const weekdays = normalizeWeekdays(raw.weekdays)
    if (weekdays?.length) rule.weekdays = weekdays
  }
  if (raw.freq === 'monthly' && raw.monthlyMode !== undefined && raw.monthlyMode !== 'day') {
    rule.monthlyMode = raw.monthlyMode
  }
  if (untilAt !== null) rule.untilAt = untilAt
  if (count !== null) rule.count = count
  if (produced !== null) rule.produced = produced
  if (raw.paused === true) rule.paused = true
  if (raw.fromCompletionDate === true) rule.fromCompletionDate = true
  if (Array.isArray(raw.excludedDays)) {
    const days = [...new Set(raw.excludedDays as string[])].sort()
    if (days.length) rule.excludedDays = days
  }
  return rule
}

/**
 * The series a row already runs, kept under a rhythm a caller named over the top of it.
 *
 * Two of the app's doors build a rule out of what a model typed, and a model has no words for a
 * ceiling, a pause or a day let go of: asked to make a task fortnightly, it names only the fortnight.
 * Writing that rule alone would delete a limit the reader never mentioned, so the series rides over.
 *
 * The two modifiers are decided by the frequency they modify rather than carried blindly: `weekdays`
 * and `monthlyMode` say which days a *given* rhythm lands on, so naming the same rhythm again without
 * them keeps the days already picked, while a different rhythm starts without days it cannot mean.
 */
export function withPreviousSeries(rule: RepeatRule, previous: RepeatRule | null | undefined): RepeatRule {
  if (!previous) return rule
  const sameRhythm = previous.freq === rule.freq
  return {
    ...previous,
    ...rule,
    weekdays: sameRhythm ? rule.weekdays ?? previous.weekdays : rule.weekdays,
    monthlyMode: sameRhythm ? rule.monthlyMode ?? previous.monthlyMode : rule.monthlyMode,
  }
}

export function shiftDays(year: number, month: number, day: number, days: number): { year: number; month: number; day: number } {
  const cursor = new Date(Date.UTC(year, month - 1, day))
  cursor.setUTCDate(cursor.getUTCDate() + days)
  return { year: cursor.getUTCFullYear(), month: cursor.getUTCMonth() + 1, day: cursor.getUTCDate() }
}

export function shiftMonths(year: number, month: number, day: number, months: number): { year: number; month: number; day: number } {
  const total = year * 12 + (month - 1) + months
  const nextYear = Math.floor(total / 12)
  const nextMonth = ((total % 12) + 12) % 12 + 1
  return { year: nextYear, month: nextMonth, day: Math.min(day, daysInMonth(nextYear, nextMonth)) }
}

/** The weekday of the first day of a month, 0 = Sunday, as the calendar rather than the machine reads it. */
export function weekdayOf(year: number, month: number, day: number): number {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay()
}

/**
 * The next day in a weekly rhythm that names several weekdays.
 *
 * The occurrence's own week is the one the due date sits in, Monday-first; the days still ahead of it
 * in that week come first, then the days of the week `interval` weeks later. A Sunday due date is the
 * last day of its week, so the following Monday is already the next week — which is what a calendar
 * says, even though it is only one day away.
 */
export function nextWeekdayOn(parts: { year: number; month: number; day: number }, interval: number, weekdays: readonly number[]): { year: number; month: number; day: number } {
  const dueWeekday = weekdayOf(parts.year, parts.month, parts.day)
  const daysSinceMonday = (dueWeekday + 6) % 7
  for (let step = 1; step <= interval * 7 + 7; step += 1) {
    if (!weekdays.includes((dueWeekday + step) % 7)) continue
    const weeksAhead = Math.floor((daysSinceMonday + step) / 7)
    if (weeksAhead !== 0 && weeksAhead !== interval) continue
    return shiftDays(parts.year, parts.month, parts.day, step)
  }
  // Unreachable with a non-empty weekday list: one interval plus a full week always contains one.
  return shiftDays(parts.year, parts.month, parts.day, interval * 7)
}

/**
 * The nth (1–5) weekday of a month, falling back to the month's last one when it has only four.
 *
 * Exported because the quick-add parser has to land a typed `every 2nd monday` on the same day this
 * advance will land the next occurrence on. Two copies of this rule would put the reader's first
 * occurrence on one day and every occurrence after it on another.
 */
export function nthWeekdayOfMonth(year: number, month: number, weekday: number, nth: number): number {
  const first = weekdayOf(year, month, 1)
  const day = 1 + (weekday - first + 7) % 7 + (nth - 1) * 7
  return day <= daysInMonth(year, month) ? day : day - 7
}

export function workdayKey(parts: { year: number; month: number; day: number }): string {
  return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`
}

export function nextWorkday(parts: { year: number; month: number; day: number }, interval: number): { year: number; month: number; day: number } {
  let cursor = parts
  let found = 0
  for (let step = 0; step < 370 * interval; step += 1) {
    cursor = shiftDays(cursor.year, cursor.month, cursor.day, 1)
    const holiday = holidayDay(workdayKey(cursor))
    const weekday = weekdayOf(cursor.year, cursor.month, cursor.day)
    if (!holiday.makeup && (holiday.off || weekday === 0 || weekday === 6)) continue
    found += 1
    if (found === interval) return cursor
  }
  return cursor
}

export function nextLunarYear(parts: { year: number; month: number; day: number }, interval: number): { year: number; month: number; day: number } {
  const lunar = solar2lunar(parts.year, parts.month, parts.day)
  if (!lunar) return shiftMonths(parts.year, parts.month, parts.day, interval * 12)
  const year = lunar.year + interval
  if (year > LUNAR_RANGE_END) return shiftMonths(parts.year, parts.month, parts.day, interval * 12)
  const hasLeapMonth = lunar2solar({ year, month: lunar.month, day: 1, isLeap: true }) !== null
  const isLeap = lunar.isLeap && hasLeapMonth
  const days = isLeap ? leapDays(year) : monthDays(year, lunar.month)
  const converted = lunar2solar({ year, month: lunar.month, day: Math.min(lunar.day, days), isLeap })
  return converted ?? shiftMonths(parts.year, parts.month, parts.day, interval * 12)
}

/**
 * The due time of the next occurrence, in the reader's own calendar.
 *
 * The arithmetic happens on wall-clock parts and goes back through `zonedTimeToUtc`, so a weekly
 * task due at 09:00 stays at 09:00 across a daylight-saving change instead of drifting to 08:00.
 * A month that lacks the day (the 31st, or 29 February) clamps to its last day.
 *
 * A weekly rule that names weekdays walks them in order inside its own week and then in the week an
 * interval away; a monthly rule can instead land on the month's last day or on the same nth weekday
 * the due date sits on. Both keep the wall-clock hour of the due date.
 */
export function nextOccurrence(dueAt: number, rule: RepeatRule, timeZone: string): number {
  const parts = getZonedParts(new Date(dueAt), timeZone)
  const interval = Math.min(MAX_REPEAT_INTERVAL, Math.max(MIN_REPEAT_INTERVAL, Math.trunc(rule.interval)))
  let next: { year: number; month: number; day: number }
  if (rule.freq === 'daily') {
    next = shiftDays(parts.year, parts.month, parts.day, interval)
  } else if (rule.freq === 'workday') {
    next = nextWorkday(parts, interval)
  } else if (rule.freq === 'lunar') {
    next = nextLunarYear(parts, interval)
  } else if (rule.freq === 'weekly') {
    next = rule.weekdays?.length
      ? nextWeekdayOn(parts, interval, rule.weekdays)
      : shiftDays(parts.year, parts.month, parts.day, interval * 7)
  } else if (rule.freq === 'monthly' && rule.monthlyMode === 'lastDay') {
    const target = shiftMonths(parts.year, parts.month, 1, interval)
    next = { ...target, day: daysInMonth(target.year, target.month) }
  } else if (rule.freq === 'monthly' && rule.monthlyMode === 'nthWeekday') {
    const target = shiftMonths(parts.year, parts.month, 1, interval)
    const nth = Math.ceil(parts.day / 7)
    next = { ...target, day: nthWeekdayOfMonth(target.year, target.month, weekdayOf(parts.year, parts.month, parts.day), nth) }
  } else if (rule.freq === 'monthly') {
    next = shiftMonths(parts.year, parts.month, parts.day, interval)
  } else {
    next = shiftMonths(parts.year, parts.month, parts.day, interval * 12)
  }
  return zonedTimeToUtc(next.year, next.month, next.day, parts.hour, parts.minute, timeZone).getTime()
}

/** How far the skipped-day walk will look ahead before it gives up, so a fully-excluded rhythm cannot spin. */
export const MAX_REPEAT_SKIPS = 400

/** The reader's own `YYYY-MM-DD` for an instant, built from the same parts every day rule already uses. */
export function zonedDay(instant: number, timeZone: string): string {
  const parts = getZonedParts(new Date(instant), timeZone)
  return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`
}

/** Why a series stopped producing occurrences, in words a surface can repeat back. */
export type RepeatStop = 'paused' | 'until' | 'count'

export interface RepeatAdvance {
  /** The instant the next occurrence is owed at, or `null` when the series has stopped. */
  dueAt: number | null
  /** Set only when `dueAt` is null: which ceiling the series ran into. */
  stopped?: RepeatStop
  /**
   * The rule to carry onto the next occurrence, with its own counter moved on.
   *
   * Equal to the incoming rule when the series stopped — a finished series has no row to write to,
   * and handing back a moved counter there would make a reopen count an occurrence nobody made.
   */
  rule: RepeatRule
}

/**
 * The next occurrence a series owes, and whether it owes one at all.
 *
 * One function owns every reason a repeat can stop, because each of them is a promise the reader made
 * through the same JSON column and two of them (`untilAt`, `count`) are only honest if they are checked
 * against the *same* candidate date the occurrence is created from. Checked against a date computed
 * elsewhere, a series can silently produce one occurrence too many on the boundary day.
 *
 * `anchorDueAt` is the row's own due date, or null when it never had one; `completedAt` is the instant
 * the reader finished it. A series with no due date and no completion-day anchor has nothing to count
 * from, and the caller already declines to date the next occurrence in that case — see `completeTask`.
 */
export function advanceRepeat(
  rule: RepeatRule,
  opts: { anchorDueAt: number | null, completedAt: number, timeZone: string },
): RepeatAdvance {
  if (rule.paused) return { dueAt: null, stopped: 'paused', rule }
  // Counted from the old due date unless the reader asked otherwise. The default is the whole point:
  // finishing Thursday's report on Friday morning should put the next one on next Thursday.
  const anchor = rule.fromCompletionDate ? opts.completedAt : (opts.anchorDueAt ?? opts.completedAt)
  // How many occurrences exist so far, this row included. A rule written before the counter existed
  // counts its own row as the first, which is the only reading that does not restart a series the
  // reader has already run three times.
  const produced = Math.max(1, Math.trunc(rule.produced ?? 1))
  if (rule.count != null && produced >= rule.count) return { dueAt: null, stopped: 'count', rule }
  const excluded = rule.excludedDays?.length ? new Set(rule.excludedDays) : null
  let candidate = nextOccurrence(anchor, rule, opts.timeZone)
  // A skipped day steps over to the next one rather than cancelling the occurrence: the rhythm goes on,
  // only this landing is let go. Bounded, so a reader who excluded every day the rule can land on gets
  // a stopped series rather than a hung request.
  for (let skips = 0; excluded && excluded.has(zonedDay(candidate, opts.timeZone)); skips += 1) {
    if (skips >= MAX_REPEAT_SKIPS) return { dueAt: null, stopped: 'until', rule }
    candidate = nextOccurrence(candidate, rule, opts.timeZone)
  }
  if (rule.untilAt != null && candidate > rule.untilAt) return { dueAt: null, stopped: 'until', rule }
  return { dueAt: candidate, rule: { ...rule, produced: produced + 1 } }
}
