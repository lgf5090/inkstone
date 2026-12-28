import { describe, expect, it, vi } from 'vitest'
import { createMinuteBudget } from '../src/worker/lib/rate-limit'
import { ApiError } from '../src/worker/lib/errors'

describe('createMinuteBudget sliding window with injectable clock', () => {
  it('blocks the request after limit inside the window and only recovers after the window elapses', () => {
    let now = 1_000_000
    const spend = createMinuteBudget(3, 'slow down', { now: () => now })
    spend('u1')
    spend('u1')
    spend('u1')
    expect(() => spend('u1')).toThrowError(ApiError)
    try {
      spend('u1')
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError)
      const apiError = error as ApiError
      expect(apiError.status).toBe(429)
      expect(apiError.details).toMatchObject({ retryAfterSec: 60 })
    }
    expect(() => spend('u2')).not.toThrow()

    now += 59_999
    expect(() => spend('u1')).toThrowError(ApiError)
    now += 1
    expect(() => spend('u1')).not.toThrow()
  })

  it('does not reset at natural wall-clock minute boundaries', () => {
    const start = 59_000
    let now = start
    const spend = createMinuteBudget(5, 'slow down', { now: () => now })
    for (let index = 0; index < 5; index += 1) spend('caller')
    now = 60_100
    expect(() => spend('caller')).toThrowError(ApiError)
    now = start + 60_000
    expect(() => spend('caller')).not.toThrow()
  })

  it('recovers gradually as older spends slide out of the window', () => {
    let now = 0
    const spend = createMinuteBudget(4, 'slow down', { now: () => now })
    spend('u')
    spend('u')
    now = 30_000
    spend('u')
    spend('u')
    now = 60_000
    spend('u')
    spend('u')
    expect(() => spend('u')).toThrowError(ApiError)
    now = 90_000
    spend('u')
    spend('u')
  })

  it('defaults to Date.now so fake timers can drive it without changing callers', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(120_000)
      const spend = createMinuteBudget(1, 'once')
      spend('u')
      expect(() => spend('u')).toThrowError(ApiError)
      vi.advanceTimersByTime(60_000)
      expect(() => spend('u')).not.toThrow()
    } finally {
      vi.useRealTimers()
    }
  })
})
