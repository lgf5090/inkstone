/** Task statistics, worklog and finish-day summary contracts. */
import type { TaskPriority } from '../assistant'
import type { TodoTask } from './model-core'
/** The spans the statistics may bucket a range into. */
export const TASK_STATS_BUCKETS = ['day', 'week', 'month'] as const

export type TaskStatsBucket = (typeof TASK_STATS_BUCKETS)[number]

/**
 * What the statistics answer with.
 *
 * The range is echoed because every number below is measured in the account's own days: a reader who
 * changes zone sees new days from then on, and the answer has to say which calendar it used. Rates are
 * fractions (0–1) rather than percentages, so a client can format them in its own locale without
 * parsing a rounded string back into a number.
 */
export interface TaskStatsRange {
  /** First day counted, `YYYY-MM-DD` in the account's zone. */
  from: string
  /** Last day counted, inclusive. */
  to: string
  bucket: TaskStatsBucket
  timezone: string
}

/**
 * The headline numbers, and the three counting rules they are measured on (plan §5 D10).
 *
 * The rules are written down rather than left to each reader because one of these numbers was published
 * before the third status existed:
 *
 * - `completionRate` is finished over finished-plus-owed. A row the reader abandoned is in neither
 *   half. Widening the denominator when `cancelled` arrived would have moved a number people already
 *   compare week to week without them doing anything — the screen would have reported a regression
 *   that was really a change of algorithm.
 * - `abandonedRate` is the term that was left out, measured on its own over everything that either
 *   ended or is still owed, so the two rates read side by side without one hiding the other.
 * - Every *time* series — `net`, the backlog ages, the streaks, the lead times — is finished work only.
 *   An abandonment says nothing about when the reader finished something, because they did not.
 */
export interface TaskStatsSummary {
  /** Finish events in the range: a repeated task counts once per completion, not once per task id. */
  completed: number
  /** Rows created in the range, whatever their status is now. */
  created: number
  /** `completed - created`; positive means the range retired more than it filed. */
  net: number
  /** Tasks still owed when the statistics ran, the unfinished half of the completion rate. */
  open: number
  /**
   * `completed / (completed + open)`, or 0 when there is nothing either way.
   *
   * Abandoned rows are in neither half — see the rule above the interface. The number a reader who has
   * used this screen for months already recognised; `abandonedRate` carries what was left out.
   */
  completionRate: number
  /** Rows abandoned in the range, counted once per row that left the plate unfinished. */
  abandoned: number
  /**
   * `abandoned / (completed + abandoned + open)`, or 0 when there is nothing to measure over.
   *
   * The denominator is the completion rate's plus the abandonments the first rate deliberately left
   * out, so the two rates read as one story: of everything that ended or is still owed, this much was
   * finished, this much given up.
   */
  abandonedRate: number
  /** Finished in the range, by their own due date. */
  onTime: number
  /** Finished in the range that carried a due date: the on-time rate's denominator. */
  onTimeDue: number
  /** `onTime / onTimeDue`, or 0 when no finished task had a due date. */
  onTimeRate: number
  /** Median `created_at → completed_at` in milliseconds; null when nothing finished. */
  medianLeadTimeMs: number | null
  /** Consecutive days with a completion ending at the range's last day (or the day before, if it is still open). */
  currentStreak: number
  /** Longest run of consecutive completion days inside the range. */
  longestStreak: number
  /** Open tasks whose due date is already in the past. */
  overdue: number
}

/** One point of the trend: a day, a week (its Monday), or a month (its first day). */
export interface TaskStatsPoint {
  day: string
  completed: number
  created: number
}

/**
 * One slice of a distribution. `id` and `name` are null for the inbox, which has no row to name it:
 * the client already has a translation for the collection every unfiled task lands in.
 */
export interface TaskStatsNamedCount {
  id: string | null
  name: string | null
  completed: number
  /** Share of the range's completions; tag shares may sum past 1 because a task can carry several. */
  share: number
}

export interface TaskStatsPriorityCount {
  priority: TaskPriority
  completed: number
  share: number
}

/** Completions by the account-zone weekday (0 = Sunday) and hour (0–23) of `completed_at`. */
export interface TaskStatsWeekdayCount {
  weekday: number
  completed: number
}

export interface TaskStatsHourCount {
  hour: number
  completed: number
}

/**
 * One occupied cell of the weekday × hour heatmap.
 *
 * Only cells that hold a completion are listed: the grid is 168 cells and most of them are empty for
 * any real account, so sending the zeros would be four kilobytes of nothing. A missing cell reads as
 * zero, which is the same answer with less wire.
 */
export interface TaskStatsWeekdayHourCount {
  weekday: number
  hour: number
  completed: number
}

export interface TaskStatsDistributions {
  byList: TaskStatsNamedCount[]
  byTag: TaskStatsNamedCount[]
  byPriority: TaskStatsPriorityCount[]
  byWeekday: TaskStatsWeekdayCount[]
  byHour: TaskStatsHourCount[]
  /** The two marginals above, crossed: when in the week the work actually gets finished. */
  byWeekdayHour: TaskStatsWeekdayHourCount[]
}

export interface TaskStatsPriorityLead {
  priority: TaskPriority
  /** How many finished rows the average is measured over; 0 means `averageMs` is null. */
  count: number
  averageMs: number | null
}

export interface TaskStatsLeadTime {
  /** Median and 90th percentile of `created_at → completed_at`, in milliseconds. */
  p50: number | null
  p90: number | null
  byPriority: TaskStatsPriorityLead[]
}

/**
 * How old the open workload is, aged from the due date when there is one and from the day it was
 * filed otherwise. `none` is the row that carries neither a usable due date nor a creation time: it
 * cannot be placed on that axis and is kept visible rather than dropped.
 */
export interface TaskStatsBacklog {
  /** Less than 7 days old, including tasks not yet due. */
  under7: number
  /** 7 to 30 days old, both ends included. */
  days7to30: number
  /** More than 30 days old. */
  over30: number
  /** No due date and no creation time to age it by. */
  none: number
}

/**
 * One bucket of the cumulative flow: how much work stood in each status when the bucket ended.
 *
 * The three bands cover the work a reader can still be asked about — owed, under way, finished — and
 * they add up to the stock that is still on one of those three shelves. They are replayed from the
 * event table rather than counted from the rows: the rows only say where a task is now, and the
 * question the chart answers is where the backlog was.
 *
 * An abandoned row is in none of them. It is not owed and it was not finished, so the event that
 * abandoned it takes the task out of the band it stood in and puts it in no band: the chart gets
 * shorter rather than showing given-up work as work done (D10).
 */
export interface TaskStatsFlowPoint {
  day: string
  todo: number
  inProgress: number
  done: number
}

export interface TodoStats {
  range: TaskStatsRange
  summary: TaskStatsSummary
  series: TaskStatsPoint[]
  /** The same buckets as `series`, holding the status of the whole backlog rather than the day's work. */
  flow: TaskStatsFlowPoint[]
  /**
   * The first day in the range on which the replayed history is real, or null while none of it is.
   *
   * Two things can put the chart back into the guess: before the event table existed there was no record
   * of a task being started, so a reading further back shows a `todo` band that silently includes work
   * already under way; and a restore writes the task rows without the history they went through, so an
   * account can hold years of backlog above a table whose first row is the day it was restored. The line
   * marks the later of the two, which is where the reading stops being an approximation.
   */
  flowTrackedSince: string | null
  distributions: TaskStatsDistributions
  leadTime: TaskStatsLeadTime
  backlog: TaskStatsBacklog
}

export function isTaskStatsBucket(value: unknown): value is TaskStatsBucket {
  return typeof value === 'string' && (TASK_STATS_BUCKETS as readonly string[]).includes(value)
}

/**
 * The dimensions the worklog groups tracked hours by.
 *
 * Three, because those are the three ways the app already files a task: the list it is in, the tags it
 * wears, and itself. A tag is deliberately allowed to overlap — the same hour appears under each of the
 * task's tags — which is why the breakdown is read one dimension at a time and never summed.
 */
export const WORKLOG_DIMENSIONS = ['list', 'tag', 'task'] as const

export type WorklogDimension = (typeof WORKLOG_DIMENSIONS)[number]

/** How many groups one reading answers with; the rest is counted, not dropped. */
export const WORKLOG_GROUP_LIMIT = 8

/** One bucket of the breakdown. */
export interface WorklogGroup {
  key: string
  label: string
  trackedMs: number
}

/** The hours the ledger holds over a window, read one dimension at a time. */
export interface Worklog {
  range: { from: string, to: string, dimension: WorklogDimension }
  /** Time the account actually spent inside the window, counting only closed spans. */
  totalMs: number
  /** How many closed spans that came from — the difference between forty hours and forty minutes. */
  entryCount: number
  /** Every day in the window, worked on or not: a day nobody touched is a zero, not an absence. */
  byDay: { day: string, trackedMs: number }[]
  byGroup: WorklogGroup[]
  /** Groups the window held beyond `WORKLOG_GROUP_LIMIT`, named rather than silently dropped. */
  truncatedGroups: number
  /** Tasks that finished in the window with a plan attached, and how many of them outgrew it. */
  estimatedCount: number
  overEstimateCount: number
  /**
   * `overEstimateCount / estimatedCount`, or `null` when nothing was planned.
   *
   * Null rather than zero, because a `0` here reads as "you never overrun" to an account that has
   * never typed an estimate — the absence of a denominator is not a result.
   */
  overEstimateRate: number | null
}

/**
 * The end-of-day pass: the four questions one close-out asks about one day.
 *
 * Four buckets, not one filtered page, because the four want different answers and share nothing else:
 * what the day finished, what the day touched but left open, what is already behind the reader, and
 * what tomorrow already holds. They are read together so the screen answers one snapshot — a pass that
 * files rows while it is open would otherwise re-cut the other three under the reader's hands.
 */
export interface FinishDayBucket {
  /** The rows, in the order the plate would have shown them. */
  rows: TodoTask[]
  /**
   * Rows the bucket held beyond the page this answer carries.
   *
   * Named rather than dropped: a close-out that quietly shows the first fifty of ninety finished tasks
   * would let the reader believe the day held fifty.
   */
  more: number
}

export interface FinishDay {
  /** The account-zone day the pass describes, and the one after it, as `YYYY-MM-DD`. */
  day: string
  tomorrow: string
  timezone: string
  /**
   * Time the ledger holds for that day, closed spans only.
   *
   * This is the worklog's own number for a one-day window, taken from the same statement, because the
   * day-close page and the statistics must not be able to disagree about how much of the day was spent.
   * The end-of-day pass reads it against the length the account plans for a working day.
   */
  trackedMs: number
  /** Closed on this day, still off the shelf. The bucket the pass files away. */
  done: FinishDayBucket
  /** Still open, with a closed span on the ledger for this day. */
  worked: FinishDayBucket
  /** Still open, due before the moment the pass was read. */
  overdue: FinishDayBucket
  /** Still open, picked for tomorrow or due inside it. */
  planned: FinishDayBucket
}
