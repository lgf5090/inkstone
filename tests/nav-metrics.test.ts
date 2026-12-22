import { describe, expect, it, vi } from 'vitest'
import { navMetric } from '../src/worker/nav/metrics'

describe('navigation metrics', () => {
  it('writes structured events and redacts credential-like field values', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    navMetric('info', 'nav.health.cron', { checked: 3, users: 2, durationMs: 12, note: 'https://example.com/?token=secret' })
    expect(log).toHaveBeenCalledTimes(1)
    expect(JSON.parse(log.mock.calls[0]![0] as string)).toEqual({
      source: 'nav',
      event: 'nav.health.cron',
      checked: 3,
      users: 2,
      durationMs: 12,
      note: 'https://example.com/?token=***',
    })
    log.mockRestore()
  })
})