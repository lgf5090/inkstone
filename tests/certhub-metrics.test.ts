import { afterEach, describe, expect, it, vi } from 'vitest'
import { certhubMetric } from '../src/worker/development/certhub/metrics'

afterEach(() => vi.restoreAllMocks())

describe('certhub metrics', () => {
  it('emits structured JSON and redacts tokens from field values', () => {
    const info = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    certhubMetric('info', 'tick', { ok: true, jobs: 3, durationMs: 12 })
    certhubMetric('warn', 'doh_call', { ok: false, endpoint: 'https://example.test/?token=secret', errorName: 'TypeError' })
    certhubMetric('error', 'acme_call', { ok: false, message: 'Bearer super-secret-token' })
    expect(JSON.parse(info.mock.calls[0]![0] as string)).toEqual({ source: 'certhub', event: 'tick', ok: true, jobs: 3, durationMs: 12 })
    const warning = JSON.parse(warn.mock.calls[0]![0] as string) as Record<string, unknown>
    expect(warning.endpoint).toBe('https://example.test/?token=***')
    const failure = JSON.parse(error.mock.calls[0]![0] as string) as Record<string, unknown>
    expect(failure.message).toBe('Bearer ***')
  })
})