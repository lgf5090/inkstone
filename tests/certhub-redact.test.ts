import { afterEach, describe, expect, it, vi } from 'vitest'
import { queryDns } from '../src/worker/development/certhub/dns/doh'
import { redactError, redactText } from '../src/worker/development/certhub/redact'

describe('certhub error redaction', () => {
  it('removes tokens, emails, secrets and URL query strings', () => {
    const error = new Error('failed https://ca.example.test/acme/order/1?token=abc&email=a@b.com with crt_secret123 and bob@example.com hidden@mail.test cookie=session123')
    const redacted = redactError(error)
    expect(redacted.message).toContain('https://ca.example.test/acme/order/1')
    for (const sensitive of ['token=abc', 'email=a@b.com', 'crt_secret123', 'bob@example.com', 'hidden@mail.test', 'session123']) {
      expect(redacted.message).not.toContain(sensitive)
    }
    expect(redacted.message.length).toBeLessThanOrEqual(160)
    expect(redactText('Authorization: Bearer abc.def')).not.toContain('abc.def')
  })
})

describe('DNS over HTTPS lookup', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('returns an empty list for a successful NODATA response', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ Status: 0 }), { status: 200 })))
    await expect(queryDns('_acme-challenge.example.com', 'TXT')).resolves.toEqual([])
  })

  it('throws a retryable dns_network error when every endpoint fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline') }))
    await expect(queryDns('_acme-challenge.example.com', 'TXT')).rejects.toMatchObject({
      status: 502,
      code: 'dns_network',
    })
  })
})