// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebsshSession } from '../src/worker/webssh/do/session'
import { WEBSSH_MAX_SESSION_LIFETIME_MS, WEBSSH_RECONNECT_GRACE_MS } from '../src/worker/webssh/constants'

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

describe('WebSSH reconnect grace', () => {
  it('keeps the shell alive and schedules an alarm when the browser socket drops', async () => {
    const storage = {
      put: vi.fn(async () => undefined),
      setAlarm: vi.fn(async () => undefined),
    }
    const session = { close: vi.fn() }
    const harness = Object.create(WebsshSession.prototype) as Record<string, unknown>
    Object.assign(harness, {
      finalized: false,
      ws: { close: vi.fn() },
      session,
      sessionId: 'session-1',
      userId: 'user-1',
      ctx: { storage },
      touch: vi.fn(() => 10_000),
      settleOutputAck: vi.fn(),
      settleHostKeyDecision: vi.fn(),
      settleAuthChallenge: vi.fn(),
      finalize: vi.fn(),
    })
    ;(harness as unknown as { onSocketClosed: (reason: string) => void }).onSocketClosed('client_closed')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(session.close).not.toHaveBeenCalled()
    expect(harness.finalize).not.toHaveBeenCalled()
    expect(storage.put).toHaveBeenCalledWith('webssh:detach-grace', expect.objectContaining({
      sessionId: 'session-1',
      reason: 'client_closed',
      deadline: 10_000 + WEBSSH_RECONNECT_GRACE_MS,
    }))
    expect(storage.setAlarm).toHaveBeenCalledWith(10_000 + WEBSSH_RECONNECT_GRACE_MS)
  })

  it('ends the session immediately when the browser sends a deliberate close frame', async () => {
    const harness = Object.create(WebsshSession.prototype) as Record<string, unknown>
    Object.assign(harness, { finalized: false, finalize: vi.fn() })
    await (harness as unknown as { handleFrame: (frame: Record<string, unknown>) => Promise<void> })
      .handleFrame({ type: 'close' })
    expect(harness.finalize).toHaveBeenCalledWith('closed', 'client_closed', '', undefined, 1000)
  })

  it('finalizes the live session when the grace alarm fires without an attach', async () => {
    const storage = {
      get: vi.fn(async () => ({ sessionId: 'session-1', userId: 'user-1', reason: 'client_closed', errorCode: '', deadline: 1 })),
      delete: vi.fn(async () => true),
    }
    const harness = Object.create(WebsshSession.prototype) as Record<string, unknown>
    Object.assign(harness, {
      finalized: false,
      ws: null,
      sessionId: 'session-1',
      userId: 'user-1',
      ctx: { storage },
      finalize: vi.fn(),
    })
    await (harness as unknown as { alarm: () => Promise<void> }).alarm()
    expect(harness.finalize).toHaveBeenCalledWith(
      'closed',
      'client_closed',
      'reconnect_timeout',
      'The browser did not reconnect in time',
      1000,
    )
  })
})
