// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { redactUrlForLog } from '../src/worker/music/redact'
import { musicProviderErrorToApiError } from '../src/worker/routes/music'
import { normalizeMusicSettings } from '../src/worker/music/settings'
import { ApiError } from '../src/worker/lib/errors'

describe('music error redaction and template validation (P2-14)', () => {
  it('strips userinfo, fragments and sensitive query values without literal $1 leaking', () => {
    const redacted = redactUrlForLog('https://user:pass@example.com/api/song?token=secret&sign=abc&id=42#frag')
    expect(redacted).not.toContain('pass')
    expect(redacted).not.toContain('secret')
    expect(redacted).not.toContain('abc')
    expect(redacted).not.toContain('$1')
    expect(redacted).toContain('id=42')
  })

  it('does not leak arbitrary internal error messages to clients', () => {
    const mapped = musicProviderErrorToApiError(new Error('SQLITE_BUSY: /secret/path'))
    expect(mapped).toBeInstanceOf(ApiError)
    expect((mapped as ApiError).message).toBe('The music provider failed')
  })

  it('rejects malformed resolver params templates at save time', () => {
    expect(() => normalizeMusicSettings({
      customResolverProfiles: [{
        id: 'p1', name: 'Profile', enabled: true, platforms: ['all'],
        urlTemplate: 'https://resolver.example/song', method: 'GET',
        paramsTemplate: '{broken',
      }],
    }, undefined)).toThrow(/valid JSON/)
  })
})