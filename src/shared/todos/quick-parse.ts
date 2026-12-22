import type { TaskPriority } from '../assistant'
import { daysInMonth, getZonedParts, zonedTimeToUtc } from '../assistant-schedule'
import { TASK_DURATION_PATTERN, parseTaskDuration } from './duration'
import { MAX_REPEAT_INTERVAL, MIN_REPEAT_INTERVAL, isTimeEstimateMs, normalizeTagNames, nthWeekdayOfMonth, remindAtFor, remindOffsetForDelta, type RemindOffset, type RepeatFrequency, type RepeatRule } from './model'
import type { QuickAddTokenKind, QuickAddToken, QuickAddParse } from './quick-parse-tables'
import { MAX_TAG_CHARS, MAX_LIST_CHARS, END_OF_DAY_HOUR, END_OF_DAY_MINUTE, DEFAULT_HOURS, PRIORITY_BY_DIGIT, CN_DIGITS, WEEKDAY_BY_CHAR, WEEKDAY_BY_NAME, WORKDAYS, REMIND_UNIT_MS, REPEAT_FREQ_BY_UNIT, ORDINAL_BY_WORD, MONTH_BY_NAME, DAY_SHIFT, EVENING_SHIFT } from './quick-parse-tables'
export * from './quick-parse-tables'

const ONE_DURATION = `(?:${TASK_DURATION_PATTERN})`

const TIME_PLAN_PATTERN = new RegExp(String.raw`(?<![\w./-])${ONE_DURATION}(?:\s*\/\s*${ONE_DURATION})?(?!\w)`, 'i')

interface Draft {
  dayShift: number | null
  monthDay: { month: number, day: number } | null
  absolute: { year: number, month: number, day: number } | null
  hour: number | null
  minute: number | null
}

function readCount(source: string): number | null {
  const digits = /^\d{1,4}/.exec(source)
  if (digits) return Number(digits[0])
  // `shi-wu` (fifteen) is the teens written with the ten first, which is the opposite of `wu-shi`
  // (fifty), and its leading character is itself the ten rather than a digit beside one. Read it before
  // the single-character lookup below, or `shi` resolves to its own value and every teen comes back as
  // ten — which is what `mei ge shi wu tian` used to mean: a rhythm every ten days.
  if (source.startsWith('\u5341')) {
    const tail = source.charAt(1)
    const extra = tail === '' || !(tail in CN_DIGITS) ? 0 : CN_DIGITS[tail]!
    return 10 + extra
  }
  const first = source.charAt(0)
  if (!(first in CN_DIGITS)) return null
  const head = CN_DIGITS[first]!
  const pair = /^(\d|[\u4e00-\u4e5d])\u5341([\u4e00-\u4e5d]?)/.exec(source)
  if (pair && pair[1]) {
    const tens = CN_DIGITS[pair[1]] ?? Number(pair[1])
    // `er-shi` is twenty, not twenty-two: the character before `shi` is how many tens there are, and
    // only a character *after* it names the units.
    const extra = pair[2] === '' || !(pair[2]! in CN_DIGITS) ? 0 : CN_DIGITS[pair[2]!]!
    if (Number.isFinite(tens)) return tens * 10 + extra
  }
  return head
}

export function normalizeQuickAddInput(input: string): string {
  return input.replace(/\s+/g, ' ').trim()
}

export function mapToSourceOffset(restIndex: number, sourcePositions: readonly number[]): number | null {
  const position = sourcePositions[restIndex] ?? -1
  return position < 0 ? null : position
}

export function normalizeWithPositions(text: string, positions: readonly number[]): { text: string, positions: number[] } {
  let kept = ''
  const keptPositions: number[] = []
  let index = 0
  while (index < text.length) {
    if (!/\s/.test(text[index]!)) {
      kept += text[index]
      keptPositions.push(positions[index]!)
      index += 1
      continue
    }
    let runEnd = index
    while (runEnd < text.length && /\s/.test(text[runEnd]!)) runEnd += 1
    // A run keeps one space only where words stand on both sides of it, which is the whole rule the
    // normalization applies to a line.
    if (kept.length > 0 && runEnd < text.length) {
      kept += ' '
      keptPositions.push(positions[index]!)
    }
    index = runEnd
  }
  return { text: kept, positions: keptPositions }
}

export function parseQuickAdd(input: string, now: number, timeZone: string): QuickAddParse {
  const tokens: QuickAddToken[] = []
  const draft: Draft = { dayShift: null, monthDay: null, absolute: null, hour: null, minute: null }
  let priority: TaskPriority | null = null
  let listName: string | null = null
  let repeat: RepeatRule | null = null
  let remindAt: number | null = null
  let remindOffset: RemindOffset | null = null
  let timeEstimateMs: number | null = null
  let timeLoggedMs: number | null = null
  const tagNames: string[] = []

  const source = normalizeQuickAddInput(input)
  let rest = source
  /** Where each character of `rest` came from in `source`; -1 marks a space a cut left standing. */
  let restPositions = source.split('').map((_, index) => index)

  /**
   * Record the span the parser just matched, placed back on `source`.
   *
   * `text` stays what it always was — the matched words, edges trimmed — and `start`/`end` are added
   * beside it, so `source.slice(start, end)` is that text by construction rather than by hope.
   */
  const record = (kind: QuickAddTokenKind, restStart: number, restEnd: number): void => {
    /** One run of characters that were neighbours in the input becomes one token of this kind. */
    const pushRun = (from: number, to: number): void => {
      let first = from
      let last = to
      while (first < last && (mapToSourceOffset(first, restPositions) === null || /\s/.test(rest[first]!))) first += 1
      while (last > first && (mapToSourceOffset(last - 1, restPositions) === null || /\s/.test(rest[last - 1]!))) last -= 1
      const start = mapToSourceOffset(first, restPositions)
      const tail = mapToSourceOffset(last - 1, restPositions)
      if (start === null || tail === null) return
      tokens.push({ kind, text: source.slice(start, tail + 1), start, end: tail + 1 })
    }

    let runStart: number | null = null
    let expected = -1
    for (let index = restStart; index < restEnd; index += 1) {
      const position = mapToSourceOffset(index, restPositions)
      if (runStart !== null && position !== null && position === expected) {
        expected = position + 1
        continue
      }
      if (runStart !== null) pushRun(runStart, index)
      runStart = position === null ? null : index
      if (position !== null) expected = position + 1
    }
    if (runStart !== null) pushRun(runStart, restEnd)
  }

  /**
   * Cut `rest`'s span out, and rebuild the text and its position table in the same pass.
   *
   * The surgery is what it always was — the words go, one space is put where they were, and the line is
   * collapsed and trimmed as `normalizeQuickAddInput` would. What is new is that the table is walked
   * alongside it, so a character that stops existing stops being counted, and the space the cut leaves
   * is carried as -1: no character of the input stands behind it.
   */
  const cut = (restStart: number, restEnd: number): void => {
    const merged = `${rest.slice(0, restStart)} ${rest.slice(restEnd)}`
    const mergedPositions = [...restPositions.slice(0, restStart), -1, ...restPositions.slice(restEnd)]
    const kept = normalizeWithPositions(merged, mergedPositions)
    rest = kept.text
    restPositions = kept.positions
  }

  /** Cut the first span matching `pattern`, record it, and hand the match back for the handler. */
  const consume = (kind: QuickAddTokenKind, pattern: RegExp, apply: (match: RegExpExecArray) => boolean): boolean => {
    const match = pattern.exec(rest)
    if (!match || match[0].length === 0) return false
    if (!apply(match)) return false
    const start = match.index
    const end = start + match[0].length
    record(kind, start, end)
    cut(start, end)
    return true
  }

  // Symbols first: they are unambiguous, and a `#` or `@` inside a date phrase would be the reader's own
  // typing rather than something a pattern can reason about.
  const tagPattern = /(?:^|\s)#([^\s#@!]{1,40})/
  while (true) {
    const match = tagPattern.exec(rest)
    if (!match) break
    const name = match[1]!
    if (name.length > MAX_TAG_CHARS) break
    tagNames.push(name)
    record('tag', match.index, match.index + match[0].length)
    cut(match.index, match.index + match[0].length)
    if (!tagPattern.test(rest)) break
  }

  consume('list', /(?:^|\s)@([^\s#@!]{1,40})/, (match) => {
    listName = match[1]!.slice(0, MAX_LIST_CHARS)
    return true
  })

  consume('priority', /(?:[!]{1}([1-4])(?=\s|$))|(?:\bp([1-4])\b)/i, (match) => {
    const digit = match[1] ?? match[2]
    if (!digit) return false
    priority = PRIORITY_BY_DIGIT[digit] ?? null
    return priority !== null
  })

  // Reminders, before the date pass: `ti qian 15 fen zhong ti xing wo` contains a numeral that a bare
  // date pattern would otherwise be glad to claim as a day of the month.
  //
  // One pattern for every distance rather than one per tier, because the tiers are a list that has to
  // match the forms: it grew from four to nine and the typed grammar would not have noticed. The
  // distance is read here and judged against the shared table, so a tier nobody offers — `45 minutes` —
  // stays prose instead of being rounded onto the nearest preset and quietly firing at the wrong hour.
  consume('remind', /\u63d0\u524d\s*(\d{1,3}|[\u4e00-\u4e5d\u5341]{1,3})?\s*(?:\u4e2a)?(\u5206\u949f|\u5c0f\u65f6|\u5929|\u65e5|\u5468)(?:\u5185)?(?:\u63d0\u9192|\u901a\u77e5)?(?:\u7ed9\u6211)?/, (match) => {
    const count = match[1] ? readCount(match[1]) : 1
    const unit = REMIND_UNIT_MS[match[2]!]
    if (count === null || count < 1 || unit === undefined) return false
    const tier = remindOffsetForDelta(count * unit)
    if (tier === 'none') return false
    remindOffset = tier
    return true
  })
  consume('remind', /(?:\u5230\u671f|\u51c6\u70b9|\u6b63\u786e\u65f6\u95f4)(?:\u63d0\u9192|\u901a\u77e5|\u544a\u8bc9\u6211)?/, (match) => {
    // Bare `dao qi` ("due") is a word people write in titles, so only the reminder spellings count.
    if (!/\u63d0\u9192|\u901a\u77e5|\u544a\u8bc9\u6211/.test(match[0])) return false
    remindOffset = 'due'
    return true
  })
  // The English door keeps one pattern for the same reason, and it keeps the words a person actually
  // types: `an hour` and `a day` are read as one of that unit rather than as their own special cases.
  consume('remind', /\bremind(?:er)?\s+me\s+(?:(?:an?\s+|a\s+)|(\d{1,3})\s*)?(minutes?|mins?|hours?|hrs?|days?|weeks?|at\s+the\s+due\s*time)?/i, (match) => {
    const words = (match[2] ?? '').toLowerCase()
    if (words === '' || words.includes('due')) {
      remindOffset = 'due'
      return true
    }
    const count = match[1] ? Number(match[1]) : 1
    const unit = REMIND_UNIT_MS[words.replace(/s$/, '')]
    if (unit === undefined || count < 1) return false
    const tier = remindOffsetForDelta(count * unit)
    if (tier === 'none') return false
    remindOffset = tier
    return true
  })

  // The plan, between the reminder and the rhythm. The order is the whole design of this pass: read
  // after the reminder, so the minutes a reminder names are spent on the reminder and never become an
  // estimate; read before the rhythm and the dates, so the `m` of `30m` is still standing when the only
  // reader that would take it for a day of the month comes round. A pair is read spent-first — `5m/1h`
  // is five minutes gone of an hour planned — and a half that is not a duration refuses the whole span,
  // because half a pair cut out of a line would leave the reader with the other half as prose.
  consume('time', TIME_PLAN_PATTERN, (match) => {
    const [first, second] = match[0].split('/')
    const estimate = parseTaskDuration(second ?? first!)
    if (estimate === null || !isTimeEstimateMs(estimate)) return false
    timeEstimateMs = estimate
    if (second !== undefined) {
      const spent = parseTaskDuration(first!)
      if (spent === null) return false
      timeLoggedMs = spent
    }
    return true
  })

  // Repeat before the single-date pass, because `mei zhou wu` names both a rhythm and a weekday, and the
  // generic rhythm pattern alone would eat the `mei zhou` and leave the `wu` stranded in the title. A
  // list — `mei zhou yi san wu`, or the same days separated by a comma — is one rule with several
  // weekdays, and the due date is the first of them that is still ahead.
  const today = getZonedParts(new Date(now), timeZone)

  // `mei ge gong zuo ri` is the same rhythm as `every weekday`: Monday to Friday, and nobody names a day.
  // Its own pass rather than a branch of the weekday list below, because that list is spelled out of the
  // characters a reader may type after `mei zhou` and `gong zuo ri` shares none of them. It also has to
  // come before the generic unit pass, which would read the trailing `ri` ("day") as a daily rhythm —
  // the wrong answer twice over, once for the interval and once for the five days.
  consume('repeat', /\u6bcf(?:\u9694)?\s*(?:\u4e2a)?\s*(\u5de5\u4f5c\u65e5|\u5de5\u4f5c\u5929)/, () => {
    repeat = { freq: 'weekly', interval: 1, weekdays: [...WORKDAYS] }
    draft.dayShift = Math.min(...WORKDAYS.map((weekday) => nextWeekdayShift(today, weekday, timeZone)))
    return true
  })

  consume('repeat', /\u6bcf(?:\u9694)?\s*(\d{1,2}|[\u4e00-\u4e5d\u5341])?\s*(?:\u4e2a)?(\u5468|\u661f\u671f|\u793c\u62dc)\s*((?:(?:\u5468|\u661f\u671f|\u793c\u62dc)?[0-9\u4e00-\u516d\u65e5\u5929])+(?:\s*[\u3001,\u548c\u53ca]\s*(?:(?:\u5468|\u661f\u671f|\u793c\u62dc)?[0-9\u4e00-\u516d\u65e5\u5929])+)*)/, (match) => {
    const days = new Set<number>()
    for (const character of match[3]!) {
      const weekday = WEEKDAY_BY_CHAR[character]
      if (weekday !== undefined) days.add(weekday)
    }
    if (!days.size) return false
    const interval = match[1] ? readCount(match[1]) : 1
    if (interval === null || interval < MIN_REPEAT_INTERVAL) return false
    const weekdays = [...days].sort((a, b) => a - b)
    repeat = { freq: 'weekly', interval: Math.min(interval, MAX_REPEAT_INTERVAL), weekdays }
    draft.dayShift = Math.min(...weekdays.map((weekday) => nextWeekdayShift(today, weekday, timeZone)))
    return true
  })
  consume('repeat', /\u6bcf(\u5929|\u65e5)/, () => {
    repeat = { freq: 'daily', interval: 1 }
    return true
  })
  // `mei yue 15 hao` names a rhythm and a date in one phrase. The generic monthly pass below is written
  // with a lookahead that refuses exactly this pair — it would otherwise read `mei yue` and call the
  // `15 hao` leftover prose — so this pattern is the only place the day of the month is heard.
  consume('repeat', /\u6bcf(?:\u4e2a)?\u6708(?:\u7684)?\s*(\d{1,2}|[0-9\u4e00-\u4e5d\u5341]+)\s*[\u53f7\u65e5](?![\u53f7\u65e5])/, (match) => {
    const dayOfMonth = readCount(match[1]!)
    if (dayOfMonth === null || dayOfMonth < 1 || dayOfMonth > 31) return false
    repeat = { freq: 'monthly', interval: 1, monthlyMode: 'day' }
    draft.dayShift = monthlyDayShift(today, dayOfMonth)
    return true
  })

  // `mei yue di er ge zhou yi`: one weekday, at one place in the month. `zui hou` (the last one) is
  // deliberately absent — see the note in the plan's R2-5c: the stored rule keeps its place from the due
  // date's own week-number, so a "last Friday" written as the fifth would read back as the fourth in a
  // month that only holds four. Saying nothing beats saying something different next month.
  consume('repeat', /\u6bcf(?:\u4e2a)?\u6708(?:\u7684)?\u7b2c\s*([\u4e00-\u4e941-5])\s*(?:\u4e2a)?\s*(?:\u5468|\u661f\u671f|\u793c\u62dc)\s*([0-9\u4e00-\u516d\u65e5\u5929])/, (match) => {
    const weekday = WEEKDAY_BY_CHAR[match[2]!]
    const nth = readCount(match[1]!)
    if (weekday === undefined || nth === null || nth < 1 || nth > 5) return false
    repeat = { freq: 'monthly', interval: 1, monthlyMode: 'nthWeekday' }
    draft.dayShift = nthWeekdayShift(today, weekday, nth)
    return true
  })

  consume('repeat', /(?:\u6bcf|\u6bcf\u9694)\s*(\d{1,2}|[0-9\u4e00-\u4e5d\u5341])?\s*(?:\u4e2a)?(\u5929|\u65e5|\u5468|\u661f\u671f|\u793c\u62dc|\u6708|\u5e74)(?!\s*[\u3001,\u548c\u53ca]?\s*[\u5e95\u672b0-9\u4e00-\u516d\u65e5\u5929])/, (match) => {
    const unit = match[2]!
    const raw = match[1]
    const interval = raw ? readCount(raw) : 1
    if (interval === null || interval < MIN_REPEAT_INTERVAL) return false
    const freq: RepeatFrequency = unit === '\u6708' ? 'monthly'
      : unit === '\u5e74' ? 'yearly'
      : unit === '\u5468' || unit === '\u661f\u671f' || unit === '\u793c\u62dc' ? 'weekly'
      : 'daily'
    repeat = { freq, interval: Math.min(interval, MAX_REPEAT_INTERVAL) }
    return true
  })
  // The English twin of `mei ge gong zuo ri`, and it has to come before the generic unit pass below for
  // the same reason: `every weekday` ends in the word `day`, and reading it as a daily rhythm would lose
  // both the five days and the week. `every day`, `every week` and `every 2 days` all miss this pattern
  // and keep the answers they already had.
  consume('repeat', /\bevery\s+(?:the\s+)?(?:week|work|working|business)\s*-?\s*days?\b/i, () => {
    repeat = { freq: 'weekly', interval: 1, weekdays: [...WORKDAYS] }
    draft.dayShift = Math.min(...WORKDAYS.map((weekday) => nextWeekdayShift(today, weekday, timeZone)))
    return true
  })
  // `every 2nd monday`, `every second Monday`: one weekday at one place in the month. It is tried before
  // the day-of-month pass below because both begin with an ordinal, and before the generic unit pass
  // because none of those three words is a unit the generic pattern knows.
  consume('repeat', /\b(?:every|each)\s+(?:month\s+)?(?:on\s+)?(?:the\s+)?(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th)\s+(mon|tues|tue|weds|wed|thurs|thur|thu|fri|sat|suns?|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i, (match) => {
    const weekday = WEEKDAY_BY_NAME[match[2]!.toLowerCase().slice(0, 3)]
    const word = match[1]!.toLowerCase()
    const nth = ORDINAL_BY_WORD[word] ?? Number(word.replace(/\D+/g, ''))
    if (weekday === undefined || !(nth >= 1 && nth <= 5)) return false
    repeat = { freq: 'monthly', interval: 1, monthlyMode: 'nthWeekday' }
    draft.dayShift = nthWeekdayShift(today, weekday, nth)
    return true
  })

  // `every 15th`, `every month on the 15th`: the same day of every month. A bare `every 15` is not this —
  // the suffix is what says "a day of the month" rather than an unfinished count — and a month too short
  // for the number lands on its last day, which is what the stored rule does on its own. The lookahead is
  // for `every 2nd day`: there the ordinal counts a rhythm rather than a day of the month, and the unit
  // pass below reads counts as digits only, so that phrase is declined by every pass and stays in the
  // title — the ruling in the plan, not an accident.
  consume('repeat', /\b(?:every|each)\s+(?:month(?:ly)?\s+)?(?:on\s+)?(?:the\s+)?(0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)(?!\s+(?:days?|weeks?|months?|years?))\b/i, (match) => {
    const dayOfMonth = Number(match[1])
    if (!Number.isFinite(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) return false
    repeat = { freq: 'monthly', interval: 1, monthlyMode: 'day' }
    draft.dayShift = monthlyDayShift(today, dayOfMonth)
    return true
  })
  consume('repeat', /\bevery\s+(?:(\d{1,2})\s+)?(day|week|month|year)s?\b/i, (match) => {
    const interval = match[1] ? Number(match[1]) : 1
    const freq = REPEAT_FREQ_BY_UNIT[match[2]!.toLowerCase()]
    if (interval < MIN_REPEAT_INTERVAL) return false
    // Read from the table rather than cast: the word a reader types is not the name the rule stores
    // (`day` is not a frequency), and the cast that used to do this handed back `freq: 'day'`, which
    // `parseRepeatRule` refuses on the way in — so `every day` from quick add saved a task that
    // repeated nothing, and said nothing about it.
    if (!freq) return false
    repeat = { freq, interval: Math.min(interval, MAX_REPEAT_INTERVAL) }
    return true
  })

  // Dates. Each pattern is tried in order and the first that applies removes its own span, so a phrase
  // cannot be read twice.

  consume('date', /(?:(?<!\u6bcf))(?:\u4e0b|\u8fd9|\u672c|\u8fd9\u4e2a)?\s*(\u5468|\u661f\u671f|\u793c\u62dc)\s*([0-9\u4e00-\u4e5d\u5929\u65e5])/, (match) => {
    const prefix = match[0].slice(0, Math.max(0, match[0].indexOf(match[1]!)))
    const next = /\u4e0b/.test(prefix)
    const named = match[2]!
    const weekday = WEEKDAY_BY_CHAR[named]
    if (weekday === undefined) return false
    const shift = nextWeekdayShift(today, weekday, timeZone)
    // `zhou wu` on a Friday means today's slot; the reader who says `xia zhou wu` means next week's, and
    // nothing in between.
    draft.dayShift = next ? shift + 7 : shift
    return true
  })

  consume('date', /(?:(?<!\u6bcf))(?:\u4e0b\s*(?:\u4e2a)?\u6708\s*\u5e95|\u672c\s*(?:\u4e2a)?\u6708\s*\u5e95|\u6708\u5e95|\u6708\u672b)/, (match) => {
    const nextMonth = /\u4e0b/.test(match[0])
    const month = nextMonth ? (today.month % 12) + 1 : today.month
    const year = nextMonth && today.month === 12 ? today.year + 1 : today.year
    draft.absolute = { year, month, day: daysInMonth(year, month) }
    return true
  })

  consume('date', /(?:\u4e0b|\u8fd9|\u672c|\u4e0b\u4e2a)?\s*\u5468\s*\u672b/, (match) => {
    const todayWeekday = new Date(zonedTimeToUtc(today.year, today.month, today.day, 12, 0, timeZone)).getUTCDay()
    const toSaturday = (6 - todayWeekday + 7) % 7
    draft.dayShift = /\u4e0b/.test(match[0]) ? toSaturday + 7 : toSaturday
    return true
  })

  for (const [word, shift] of Object.entries(DAY_SHIFT)) {
    if (consume('date', new RegExp(`(?:^|\\s)${word}`), () => {
      draft.dayShift = shift
      return true
    })) break
  }

  for (const [word, shift] of Object.entries(EVENING_SHIFT)) {
    if (consume('date', new RegExp(word), () => {
      draft.dayShift = shift
      draft.hour = DEFAULT_HOURS['\u665a\u4e0a']!
      return true
    })) break
  }

  consume('date', /(\d{4})[-/](\d{1,2})[-/](\d{1,2})/, (match) => {
    draft.absolute = { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) }
    return true
  })
  consume('date', /(\d{1,2})\s*(?:\u6708)\s*(\d{1,2})\s*(?:\u65e5|\u53f7)?/, (match) => {
    draft.monthDay = { month: Number(match[1]), day: Number(match[2]) }
    return true
  })
  consume('date', /\b(\d{1,2})[/-](\d{1,2})\b/, (match) => {
    draft.monthDay = { month: Number(match[1]), day: Number(match[2]) }
    return true
  })
  consume('date', /\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i, (match) => {
    const month = MONTH_BY_NAME[match[1]!.toLowerCase().slice(0, 3)]
    if (!month) return false
    draft.monthDay = { month, day: Number(match[1]) }
    return true
  })
  consume('date', /\b(next\s+)?(mon|tues|tue|weds|wed|thurs|thur|thu|fri|sat|suns?|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i, (match) => {
    const key = match[2]!.toLowerCase().slice(0, 3)
    const weekday = WEEKDAY_BY_NAME[key]
    if (weekday === undefined) return false
    const shift = nextWeekdayShift(today, weekday, timeZone)
    draft.dayShift = match[1] ? shift + 7 : shift
    return true
  })
  consume('date', /\b(today|tonight|tomorrow)\b/i, (match) => {
    const word = match[1]!.toLowerCase()
    draft.dayShift = word === 'tomorrow' ? 1 : 0
    if (word === 'tonight') draft.hour = DEFAULT_HOURS['\u665a\u4e0a']!
    return true
  })
  consume('date', /\bin\s+(\d{1,3})\s+days?\b/i, (match) => {
    draft.dayShift = Number(match[1])
    return true
  })
  consume('date', /(\d{1,3}|[0-9\u4e00-\u4e5d\u5341]+)\s*(?:\u4e2a)?\s*\u5929\u540e/, (match) => {
    const count = readCount(match[1]!)
    if (count === null || count === 0) return false
    draft.dayShift = count
    return true
  })

  // Times, last: a period word is meaningful on its own, and a number with `dian` or a colon is not a date.
  consume('time', /(?:\u65e9\u4e0a|\u4e0a\u5348|\u4e2d\u5348|\u4e0b\u5348|\u665a\u4e0a|\u591c\u91cc)\s*(\d{1,2}|[0-9\u4e00-\u4e5d\u5341]+)?\s*(?:\u70b9|\u65f6)?\s*(?:\u534a|(\d{1,2})\s*\u5206|[:\uff1a](\d{2}))?/, (match) => {
    const period = match[0].match(/^\s*(\u65e9\u4e0a|\u4e0a\u5348|\u4e2d\u5348|\u4e0b\u5348|\u665a\u4e0a|\u591c\u91cc)/)![1]!
    const hourWords = match[1]
    const rawHour = hourWords ? readCount(hourWords) : null
    if (hourWords !== undefined && hourWords !== null && rawHour === null) return false
    let hour = rawHour ?? DEFAULT_HOURS[period]!
    const half = /(?:\u534a)$/.test(match[0])
    const minutes = match[2] ? Number(match[2]) : match[3] ? Number(match[3]) : half ? 30 : 0
    const pm = period === '\u4e0b\u5348' || period === '\u665a\u4e0a' || period === '\u591c\u91cc'
    if (pm && hour < 12) hour += 12
    if (hour > 23) return false
    draft.hour = hour % 24
    draft.minute = minutes > 59 ? 0 : minutes
    return true
  })
  consume('time', /(?<![\d:])(\d{1,2}|[\u4e00-\u4e5d\u5341]+)\s*\u70b9(?:\u534a|(\d{1,2})\s*\u5206)?/, (match) => {
    // A period word has already answered this one, and a rhythm count is not a clock.
    if (draft.hour !== null) return false
    const hour = readCount(match[1]!)
    if (hour === null || hour > 23) return false
    draft.hour = hour
    draft.minute = match[0].endsWith('\u534a') ? 30 : match[2] ? Number(match[2]) : 0
    return true
  })
  consume('time', /\b(\d{1,2})\s*[:\uff1a]\s*(\d{2})\b/, (match) => {
    const hour = Number(match[1])
    const minute = Number(match[2])
    if (hour > 23 || minute > 59) return false
    draft.hour = hour
    draft.minute = minute
    return true
  })
  consume('time', /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i, (match) => {
    const suffix = match[3]!.toLowerCase()
    let hour = Number(match[1])
    if (hour < 1 || hour > 12) return false
    if (suffix === 'pm' && hour !== 12) hour += 12
    if (suffix === 'am' && hour === 12) hour = 0
    draft.hour = hour
    draft.minute = match[2] ? Number(match[2]) : 0
    return true
  })

  // Resolve the day the words pointed at, then the hour, in the reader's own zone.
  let resolved: { year: number, month: number, day: number } | null = null
  if (draft.absolute) {
    resolved = draft.absolute
  } else if (draft.monthDay) {
    // A bare `10-25` is this year's, and when that day has already passed it is next year's — the same
    // reading a reference app gives, and the only one that keeps `12-31` in January useful.
    const candidate = { year: today.year, month: draft.monthDay.month, day: draft.monthDay.day }
    const candidateMillis = zonedTimeToUtc(candidate.year, candidate.month, candidate.day, 23, 59, timeZone).getTime()
    resolved = candidateMillis < now ? { ...candidate, year: candidate.year + 1 } : candidate
  } else {
    const shift = draft.dayShift
    if (shift !== null) {
      const shifted = new Date(zonedTimeToUtc(today.year, today.month, today.day, 12, 0, timeZone))
      shifted.setUTCDate(shifted.getUTCDate() + shift)
      resolved = { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() }
    }
  }

  let dueAt: number | null = null
  if (resolved) {
    const hour = draft.hour ?? END_OF_DAY_HOUR
    const minute = draft.minute ?? (draft.hour === null ? END_OF_DAY_MINUTE : 0)
    dueAt = zonedTimeToUtc(resolved.year, resolved.month, resolved.day, hour, minute, timeZone).getTime()
    // A day named without a clock means "by the end of it". When that instant is already behind the
    // reader the day still stands and the hour stays at the end of it — moving the day silently is the
    // mistake a reader cannot see, while a late hour is one they can.
  } else if (draft.hour !== null) {
    // A time with no day: today if it is still ahead, otherwise the same hour tomorrow.
    const tonight = zonedTimeToUtc(today.year, today.month, today.day, draft.hour, draft.minute ?? 0, timeZone).getTime()
    const day = tonight > now ? { year: today.year, month: today.month, day: today.day } : shiftDay(today, 1, timeZone)
    dueAt = zonedTimeToUtc(day.year, day.month, day.day, draft.hour, draft.minute ?? 0, timeZone).getTime()
  }

  // The fourth copy of the tier arithmetic, found by the tier list growing: this local ternary chain
  // only knew 15m/1h/1d, and every other tier fell through its `: 0` to "at the due time" — so a reader
  // who typed `ti qian 5 fen zhong` got a reminder that fired late, silently, with the words still
  // painted in the preview. One table now, the same one the server reads.
  if (dueAt !== null && remindOffset !== null) remindAt = remindAtFor(dueAt, remindOffset)

  // Grouped for the preview row, which reads better by field than by position: the order of this array
  // is not the order of the words. Anything that paints or speaks the line uses `start` for that.
  tokens.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind))

  return {
    title: rest.trim(),
    source,
    dueAt,
    remindAt,
    priority,
    tags: normalizeTagNames(tagNames),
    listName,
    repeat,
    timeEstimateMs,
    timeLoggedMs,
    tokens,
  }
}

const KIND_ORDER: QuickAddTokenKind[] = ['date', 'time', 'repeat', 'remind', 'priority', 'list', 'tag']

function shiftDay(parts: { year: number, month: number, day: number }, days: number, timeZone: string) {
  const shifted = new Date(zonedTimeToUtc(parts.year, parts.month, parts.day, 12, 0, timeZone))
  shifted.setUTCDate(shifted.getUTCDate() + days)
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() }
}

function nextWeekdayShift(parts: { year: number, month: number, day: number }, weekday: number, timeZone: string): number {
  const anchor = new Date(zonedTimeToUtc(parts.year, parts.month, parts.day, 12, 0, timeZone))
  return (weekday - anchor.getUTCDay() + 7) % 7
}

const DAY_MS = 86_400_000

function dayGap(from: { year: number, month: number, day: number }, year: number, month: number, day: number): number {
  return Math.round((Date.UTC(year, month - 1, day) - Date.UTC(from.year, from.month - 1, from.day)) / DAY_MS)
}

function monthlyDayShift(parts: { year: number, month: number, day: number }, dayOfMonth: number): number {
  let year = parts.year
  let month = parts.month
  if (dayOfMonth < parts.day) {
    month += 1
    if (month > 12) {
      month = 1
      year += 1
    }
  }
  return dayGap(parts, year, month, Math.min(dayOfMonth, daysInMonth(year, month)))
}

function nthWeekdayShift(parts: { year: number, month: number, day: number }, weekday: number, nth: number): number {
  const thisMonth = nthWeekdayOfMonth(parts.year, parts.month, weekday, nth)
  if (thisMonth >= parts.day) return thisMonth - parts.day
  const year = parts.month === 12 ? parts.year + 1 : parts.year
  const month = parts.month === 12 ? 1 : parts.month + 1
  return dayGap(parts, year, month, nthWeekdayOfMonth(year, month, weekday, nth))
}
