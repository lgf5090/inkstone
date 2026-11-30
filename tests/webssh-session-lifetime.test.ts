// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebsshSession } from '../src/worker/webssh/do/session'
import { WEBSSH_MAX_SESSION_LIFETIME_MS } from '../src/worker/webssh/constants'

afterEach(() => {
  vi.useRealTimers()
})

describe('WebSSH session lifetime', () => {
  it('keeps a session alive for 24 hours and then closes it as max_lifetime', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-29T00:00:00Z'))
    const harness = Object.create(WebsshSession.prototype) as {
      sessionStartedAt: number
      finalized: boolean
      sendFrame: ReturnType<typeof vi.fn>
      finalize: ReturnType<typeof vi.fn>
      armLifetime(): void
    }
    harness.sessionStartedAt = Date.now()
    harness.finalized = false
    harness.sendFrame = vi.fn()
    harness.finalize = vi.fn()
    harness.armLifetime()

    vi.advanceTimersByTime(WEBSSH_MAX_SESSION_LIFETIME_MS - 1)
    expect(harness.finalize).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(harness.sendFrame).toHaveBeenCalledWith({ type: 'exit', reason: 'max_lifetime', message: 'The session reached its maximum lifetime' })
    expect(harness.finalize).toHaveBeenCalledWith('closed', 'max_lifetime', 'max_lifetime', 'maximum session lifetime reached', 1000)
    expect(WEBSSH_MAX_SESSION_LIFETIME_MS).toBe(24 * 60 * 60_000)
  })
})
