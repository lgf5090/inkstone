/** Reminder, snooze, timer, focus and time-entry contracts and validators. */
/** The most reminders one task may carry. Five is what the reference app's paid tier offers. */
export const MAX_REMINDERS_PER_TASK = 5

/**
 * The durations a "remind me again" press offers, in minutes: ten minutes, an hour, nine hours
 * ("tonight") and a day ("tomorrow morning"). Deliberately durations rather than wall-clock times:
 * a snooze must work the same whatever zone the account is in or however close to midnight it is.
 */
export const SNOOZE_MINUTES = [10, 60, 540, 1440] as const

export type SnoozeMinutes = (typeof SNOOZE_MINUTES)[number]

/**
 * The shortest and longest a hand-typed snooze may be: a minute from now, or a week.
 *
 * The four presets are a menu, not the vocabulary — "in 45 minutes" is a real answer to a reminder
 * that arrived at the wrong moment, and refusing it because it is not on the list would be the menu
 * deciding for the reader. A week is the ceiling because a longer one is a due date, which the editor
 * already has a field for.
 */
export const MIN_SNOOZE_MINUTES = 1

export const MAX_SNOOZE_MINUTES = 10_080

export function isSnoozeMinutes(value: unknown): value is SnoozeMinutes {
  return typeof value === 'number' && (SNOOZE_MINUTES as readonly number[]).includes(value)
}

/**
 * A snooze of any length inside the range, or null for a value the route must refuse.
 *
 * Kept beside `isSnoozeMinutes` rather than replacing it: the presets answer "which menu row is this",
 * which is a question with four answers, while this answers "how long did the reader ask for", which
 * has 10,080. A whole number only — a fractional minute would make `remind_at` a time nobody chose.
 */
export function snoozeMinutesOrNull(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return null
  if (value < MIN_SNOOZE_MINUTES || value > MAX_SNOOZE_MINUTES) return null
  return value
}

// ------------------------------------------------------------- time ledger

/** Who wrote a ledger row: the stopwatch, the focus overlay, or a hand-entered span. */
export const TIME_ENTRY_SOURCES = ['timer', 'focus', 'manual'] as const

export type TimeEntrySource = (typeof TIME_ENTRY_SOURCES)[number]

export function isTimeEntrySource(value: unknown): value is TimeEntrySource {
  return typeof value === 'string' && (TIME_ENTRY_SOURCES as readonly string[]).includes(value)
}

/**
 * One interval on the ledger: a timed run (one row per account day it touched), or a back-filled span.
 *
 * `day` is the account's calendar day the interval belongs to, fixed by the server at write time —
 * a client never names it. `endAt` is null only while a timer is running; every aggregate reads the
 * closed rows, and a running row's own `day` is display-only. One row per account may run at a time;
 * the database, not the client, enforces that (`ux_todos_time_open`).
 */
export interface TodoTimeEntry {
  id: string
  taskId: string
  /** Instant the interval began, UTC milliseconds. */
  startAt: number
  /** Instant it ended, or null while it is still running. */
  endAt: number | null
  /** `YYYY-MM-DD` in the account's zone, the day the interval was filed under. */
  day: string
  source: TimeEntrySource
  createdAt: number
  updatedAt: number
}

/** Which phase of a pomodoro cycle a focus record describes. */
export const FOCUS_RUN_KINDS = ['work', 'short_break', 'long_break'] as const

export type FocusRunKind = (typeof FOCUS_RUN_KINDS)[number]

export function isFocusRunKind(value: unknown): value is FocusRunKind {
  return typeof value === 'string' && (FOCUS_RUN_KINDS as readonly string[]).includes(value)
}

/**
 * One finished focus phase: a work block or a break, as the overlay measured it.
 *
 * `day` is the account's calendar day the phase ended on, written by the server. `completed` says
 * whether the phase reached its plan; a manual finish or a skipped break is a real record too, because
 * the time still passed and the history should not lie about it.
 */
export interface TodoFocusRun {
  id: string
  taskId: string | null
  kind: FocusRunKind
  startedAt: number
  endedAt: number
  plannedMs: number
  actualMs: number
  completed: boolean
  day: string
  createdAt: number
}

export interface TodoFocusDay {
  day: string
  workMs: number
  rounds: number
}

export interface TodoFocusTaskRow {
  taskId: string
  title: string
  workMs: number
  rounds: number
}

/** The focus history one window holds, plus today's reading even when the window excludes it. */
export interface TodoFocusStats {
  range: { from: string; to: string }
  workMs: number
  breakMs: number
  workRounds: number
  completedRounds: number
  today: TodoFocusDay
  byDay: TodoFocusDay[]
  byTask: TodoFocusTaskRow[]
  truncatedTasks: number
}

/**
 * How far a client's clock may run ahead of the server's before a timestamp is refused.
 *
 * Five minutes covers the drift a sleeping laptop rebuilds on wake; past that the request is
 * describing a future that has not happened, and the ledger must not carry it.
 */
export const MAX_TIMER_START_FUTURE_MS = 5 * 60_000

/**
 * How far back the ledger may be written.
 *
 * Four hundred days is one remembered year plus its leap, the practical ceiling on "when did I do
 * this"; anything older is not a back-fill but a client clock nobody set, and a 'yesterday of 25
 * hours' filed against an ancient day is indistinguishable from real work afterwards. The account's
 * own creation time floors it further.
 */
export const MAX_TIME_ENTRY_AGE_DAYS = 400

/** The longest one interval may hold, in milliseconds. */
export const MAX_SINGLE_TIME_ENTRY_MS = 4 * 60 * 60_000

/** The most total a single account day may hold, in milliseconds — a day only has this many. */
export const MAX_DAY_TRACKED_MS = 24 * 60 * 60_000

/**
 * The largest estimate one task may carry, in milliseconds.
 *
 * Ten days of work is the ceiling a reader plans against, and one hundred hours is already a project
 * rather than a task; a bigger number is a client that mistyped a unit, and storing it would make every
 * consumption bar on the screen read as empty. Null — no estimate — is always accepted and is what a
 * clear writes.
 */
export const MAX_TIME_ESTIMATE_MS = 10 * 24 * 60 * 60_000

/**
 * The estimate presets the picker offers, in milliseconds.
 *
 * The same ladder the reference app puts beside its free-text field: quarters, halves and whole hours up
 * to a working day. They are values rather than labels because a label is the reader's language and this
 * file is not — `formatTaskDuration` renders whichever one is picked, and the custom entry parses the same
 * words back.
 */
export const TIME_ESTIMATE_PRESETS_MS = [
  5 * 60_000,
  10 * 60_000,
  15 * 60_000,
  30 * 60_000,
  45 * 60_000,
  60 * 60_000,
  90 * 60_000,
  120 * 60_000,
  180 * 60_000,
  240 * 60_000,
  360 * 60_000,
  480 * 60_000,
] as const

/** Whether a value is an estimate the task row may carry: a whole number of milliseconds inside the ceiling. */
export function isTimeEstimateMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_TIME_ESTIMATE_MS
}

/**
 * The reminder instants a caller asked for, as this app stores them.
 *
 * Absolute UTC milliseconds, ascending and deduplicated, and never more than five: two form rows that
 * name the same minute are one reminder, and a caller that sends six is held to the same ceiling the
 * route states. A value that is not a finite number is dropped rather than turned into `NaN`, which
 * would make every comparison false and park the row outside every sweep.
 */
export function normalizeReminderTimes(values: readonly number[]): number[] {
  const unique = new Set<number>()
  for (const value of values) {
    if (typeof value !== 'number' || !Number.isFinite(value)) continue
    unique.add(Math.trunc(value))
  }
  return [...unique].sort((a, b) => a - b).slice(0, MAX_REMINDERS_PER_TASK)
}
