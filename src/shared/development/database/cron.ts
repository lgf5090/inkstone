const FIELD_BOUNDS: ReadonlyArray<readonly [number, number]> = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
]

function parseField(field: string, min: number, max: number): Set<number> {
  if (!field) throw new Error('Cron field cannot be empty')
  const values = new Set<number>()
  for (const part of field.split(',')) {
    if (!part) throw new Error('Cron list contains an empty item')
    const [rangePart = '', stepPart] = part.split('/')
    if (part.split('/').length > 2) throw new Error('Cron step is invalid')
    const step = stepPart === undefined ? 1 : Number(stepPart)
    if (!Number.isInteger(step) || step < 1 || step > max - min + 1) throw new Error('Cron step is out of range')
    let start = min
    let end = max
    if (rangePart !== '*') {
      if (rangePart.includes('-')) {
        const [left, right, extra] = rangePart.split('-')
        if (extra !== undefined || !left || !right) throw new Error('Cron range is invalid')
        start = Number(left)
        end = Number(right)
      } else {
        start = Number(rangePart)
        end = stepPart === undefined ? start : max
      }
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) {
        throw new Error('Cron value is out of range')
      }
    }
    for (let value = start; value <= end; value += step) values.add(value)
  }
  return values
}

export interface ParsedCron {
  minutes: Set<number>
  hours: Set<number>
  days: Set<number>
  months: Set<number>
  weekdays: Set<number>
  dayAny: boolean
  weekdayAny: boolean
}

export function parseCronExpression(expression: string): ParsedCron {
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5) throw new Error('Cron expression must have five fields')
  const [minuteField, hourField, dayField, monthField, weekdayField] = fields as [string, string, string, string, string]
  const weekdays = parseField(weekdayField, FIELD_BOUNDS[4]![0], FIELD_BOUNDS[4]![1])
  if (weekdays.delete(7)) weekdays.add(0)
  return {
    minutes: parseField(minuteField, FIELD_BOUNDS[0]![0], FIELD_BOUNDS[0]![1]),
    hours: parseField(hourField, FIELD_BOUNDS[1]![0], FIELD_BOUNDS[1]![1]),
    days: parseField(dayField, FIELD_BOUNDS[2]![0], FIELD_BOUNDS[2]![1]),
    months: parseField(monthField, FIELD_BOUNDS[3]![0], FIELD_BOUNDS[3]![1]),
    weekdays,
    dayAny: dayField === '*',
    weekdayAny: weekdayField === '*',
  }
}

export const CRON_EXPRESSION_MAX_LENGTH = 120

export function isValidCronExpression(expression: string): boolean {
  if (expression.length === 0 || expression.length > CRON_EXPRESSION_MAX_LENGTH) return false
  try {
    parseCronExpression(expression)
    return true
  } catch {
    return false
  }
}

export function matchesCron(parsed: ParsedCron, date: Date): boolean {
  if (!parsed.minutes.has(date.getUTCMinutes())) return false
  if (!parsed.hours.has(date.getUTCHours())) return false
  if (!parsed.months.has(date.getUTCMonth() + 1)) return false
  const dayMatches = parsed.days.has(date.getUTCDate())
  const weekdayMatches = parsed.weekdays.has(date.getUTCDay())
  if (parsed.dayAny && parsed.weekdayAny) return true
  if (parsed.dayAny) return weekdayMatches
  if (parsed.weekdayAny) return dayMatches
  return dayMatches || weekdayMatches
}

const MINUTE_MS = 60_000
const MAX_SEARCH_MINUTES = 366 * 24 * 60

export function nextCronTime(expression: string, afterMs: number): number {
  const parsed = parseCronExpression(expression)
  let candidate = Math.floor(afterMs / MINUTE_MS) * MINUTE_MS + MINUTE_MS
  for (let step = 0; step < MAX_SEARCH_MINUTES; step += 1) {
    if (matchesCron(parsed, new Date(candidate))) return candidate
    candidate += MINUTE_MS
  }
  throw new Error('Cron expression has no occurrence within one year')
}