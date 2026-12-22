import type { TaskPriority } from '../assistant'
import { MAX_LIST_NAME_CHARS, MAX_TAG_NAME_CHARS, type RepeatFrequency, type RepeatRule } from './model'

export type QuickAddTokenKind = 'date' | 'time' | 'repeat' | 'remind' | 'priority' | 'tag' | 'list'

export interface QuickAddToken {
  kind: QuickAddTokenKind
  /** The exact words that were understood, as they appeared in the input. */
  text: string
  /**
   * Where those words sit in `QuickAddParse.source` — the input with runs of whitespace collapsed to
   * one space and the ends trimmed, which is what `source` holds and what a highlight layer paints.
   *
   * Every coordinate here is measured against that one string, never against the raw keystrokes and
   * never against the shrinking working string the parser cuts its spans out of. A caller holding the
   * raw line maps `start`/`end` across with `normalizeWithPositions`; the board's inline field does
   * exactly that in `features/todos/quick-add-highlight.ts`.
   */
  start: number
  /** One past the last character of the token, in the same coordinates as `start`. */
  end: number
}

export interface QuickAddParse {
  /** The input with every recognised span cut out; whitespace collapsed, never invented. */
  title: string
  /**
   * The string `tokens` are measured against: `input` with `\s+` collapsed to single spaces and
   * trimmed, exactly as the parser reads it. The raw input is not it whenever the reader typed two
   * spaces in a row or left the line open at either end.
   */
  source: string
  dueAt: number | null
  remindAt: number | null
  priority: TaskPriority | null
  tags: string[]
  listName: string | null
  repeat: RepeatRule | null
  /**
   * The plan the line carries, in milliseconds, or null when it named none.
   *
   * `1h`, `30m`, `1h20m` and the right half of `5m/1h` all land here: it is what the row says the work
   * will take, which is a column of the row and what the create body carries.
   */
  timeEstimateMs: number | null
  /**
   * Hours the line says have already gone, in milliseconds: the left half of `5m/1h`.
   *
   * Null unless the line was written as a pair. It is a fact about the ledger rather than a property of
   * the row, so a caller files it through the ledger's back-fill door and not on the create body.
   */
  timeLoggedMs: number | null
  tokens: QuickAddToken[]
}

export const MAX_TAG_CHARS = MAX_TAG_NAME_CHARS

export const MAX_LIST_CHARS = MAX_LIST_NAME_CHARS

export const END_OF_DAY_HOUR = 23

export const END_OF_DAY_MINUTE = 59

export const DEFAULT_HOURS: Record<string, number> = {
  '\u65e9\u4e0a': 8, // zao-shang, morning
  '\u4e0a\u5348': 9, // shang-wu, a.m.
  '\u4e2d\u5348': 12, // zhong-wu, noon
  '\u4e0b\u5348': 14, // xia-wu, p.m.
  '\u665a\u4e0a': 19, // wan-shang, evening
  '\u591c\u91cc': 21, // ye-li, night
}

export const PRIORITY_BY_DIGIT: Record<string, TaskPriority> = {
  '1': 'urgent',
  '2': 'high',
  '3': 'medium',
  '4': 'low',
}

export const CN_DIGITS: Record<string, number> = {
  '\u96f6': 0, // ling
  '\u4e00': 1, // yi
  '\u4e8c': 2, // er
  '\u4e24': 2, // liang, the spoken two
  '\u4e09': 3, // san
  '\u56db': 4, // si
  '\u4e94': 5, // wu
  '\u516d': 6, // liu
  '\u4e03': 7, // qi
  '\u516b': 8, // ba
  '\u4e5d': 9, // jiu
  '\u5341': 10, // shi
}

export const WEEKDAY_BY_CHAR: Record<string, number> = {
  '\u4e00': 1, // yi, Monday
  '\u4e8c': 2, // er, Tuesday
  '\u4e09': 3, // san, Wednesday
  '\u56db': 4, // si, Thursday
  '\u4e94': 5, // wu, Friday
  '\u516d': 6, // liu, Saturday
  '\u65e5': 0, // ri, Sunday
  '\u5929': 0, // tian, Sunday in its spoken form
  '0': 0,
  '1': 1,
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  '7': 0,
}

export const WEEKDAY_BY_NAME: Record<string, number> = {
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
}

export const WORKDAYS = [1, 2, 3, 4, 5] as const

export const REMIND_UNIT_MS: Record<string, number> = {
  '\u5206\u949f': 60_000,
  '\u5c0f\u65f6': 3_600_000,
  '\u5929': 86_400_000,
  '\u65e5': 86_400_000,
  '\u5468': 604_800_000,
  minute: 60_000,
  min: 60_000,
  hour: 3_600_000,
  hr: 3_600_000,
  day: 86_400_000,
  week: 604_800_000,
}

export const REPEAT_FREQ_BY_UNIT: Record<string, RepeatFrequency | undefined> = {
  day: 'daily',
  week: 'weekly',
  month: 'monthly',
  year: 'yearly',
}

export const ORDINAL_BY_WORD: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5,
}

export const MONTH_BY_NAME: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
}

export const DAY_SHIFT: Record<string, number> = {
  '\u4eca\u5929': 0, // jin-tian, today
  '\u4eca\u65e5': 0, // jin-ri, today (written)
  '\u660e\u5929': 1, // ming-tian, tomorrow
  '\u660e\u65e5': 1, // ming-ri, tomorrow (written)
  '\u540e\u5929': 2, // hou-tian, the day after tomorrow
  '\u5927\u540e\u5929': 3, // da-hou-tian, three days out
}

export const EVENING_SHIFT: Record<string, number> = {
  '\u4eca\u665a': 0, // jin-wan, tonight
  '\u660e\u665a': 1, // ming-wan, tomorrow evening
}
