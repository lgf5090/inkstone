import { describe, expect, it } from 'vitest'
import { isValidCronExpression, nextCronTime, parseCronExpression } from './cron'

describe('database cron expressions', () => {
  it('computes the next matching UTC minute', () => {
    const after = Date.UTC(2026, 0, 5, 10, 7, 30)
    expect(new Date(nextCronTime('*/15 * * * *', after)).toISOString()).toBe('2026-01-05T10:15:00.000Z')
    expect(new Date(nextCronTime('0 3 * * *', after)).toISOString()).toBe('2026-01-06T03:00:00.000Z')
  })

  it('supports weekday lists, ranges, and Sunday as seven', () => {
    const after = Date.UTC(2026, 0, 4, 10, 0, 0)
    expect(new Date(nextCronTime('30 4 * * 1-5', after)).toISOString()).toBe('2026-01-05T04:30:00.000Z')
    expect(parseCronExpression('0 0 * * 7').weekdays.has(0)).toBe(true)
  })

  it('rejects malformed expressions', () => {
    expect(isValidCronExpression('0 * * *')).toBe(false)
    expect(isValidCronExpression('61 * * * *')).toBe(false)
    expect(isValidCronExpression('*/0 * * * *')).toBe(false)
    expect(isValidCronExpression('0 3 * * 1')).toBe(true)
  })
})