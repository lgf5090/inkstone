import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkRateLimit, clearRateLimit } from '../src/worker/lib/rate-limit'

describe('the isolate rate-limit table', () => {
  beforeEach(() => {
    clearRateLimit()
  })

  afterEach(() => {
    clearRateLimit()
  })

  it('evicts the oldest key instead of growing without bound', () => {
    expect(checkRateLimit('victim', 1, 60_000, 1).ok).toBe(true)
    for (let index = 0; index < 5_000; index += 1) {
      expect(checkRateLimit(`caller-${index}`, 1, 60_000, 1).ok).toBe(true)
    }

    expect(checkRateLimit('victim', 1, 60_000, 1).ok).toBe(true)
  })
})
