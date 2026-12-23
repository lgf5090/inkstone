// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { assertCerthubTestOverridesAllowed } from '../src/worker/development/certhub/environment-guard'
import type { Env } from '../src/worker/env'

afterEach(() => vi.unstubAllEnvs())

describe('certhub production override guard', () => {
  it('allows test overrides outside production builds', () => {
    expect(() => assertCerthubTestOverridesAllowed({ CERTHUB_ALLOW_INSECURE_ACME: '1' } as Env)).not.toThrow()
  })

  it('rejects insecure ACME and custom endpoints in production builds', () => {
    vi.stubEnv('PROD', 'true')
    expect(() => assertCerthubTestOverridesAllowed({ CERTHUB_ALLOW_INSECURE_ACME: '1' } as Env)).toThrow(/disabled in production/)
    expect(() => assertCerthubTestOverridesAllowed({ CERTHUB_DOH_ENDPOINT: 'https://doh.test' } as Env)).toThrow(/disabled in production/)
    expect(() => assertCerthubTestOverridesAllowed({ CERTHUB_ACME_DIRECTORY: 'https://acme.test' } as Env)).toThrow(/disabled in production/)
    expect(() => assertCerthubTestOverridesAllowed({} as Env)).not.toThrow()
  })
})