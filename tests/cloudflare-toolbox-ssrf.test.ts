// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { probeHttp } from '../src/worker/cloudflare/toolbox'

afterEach(() => vi.unstubAllGlobals())

function doh(address: string): Response {
  return Response.json({ Answer: [{ type: 1, data: address }] })
}

describe('toolbox probe SSRF guard', () => {
  it('refuses a host that resolves to a private address', async () => {
    let probed = 0
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
      if (url.hostname === 'cloudflare-dns.com') return doh('10.0.0.7')
      probed += 1
      return new Response('should not be reached')
    })

    await expect(probeHttp('https://internal.example.test', 'GET')).rejects.toMatchObject({
      status: 400,
    })
    expect(probed).toBe(0)
  })

  it('refuses a redirect to a metadata address and re-checks every hop', async () => {
    const probed: string[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
      if (url.hostname === 'cloudflare-dns.com') return doh('93.184.216.34')
      probed.push(url.toString())
      return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } })
    })

    await expect(probeHttp('https://public.example.test/start', 'GET')).rejects.toMatchObject({
      status: 400,
    })
    expect(probed).toEqual(['https://public.example.test/start'])
  })

  it('returns a normal public response', async () => {
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
      if (url.hostname === 'cloudflare-dns.com') return doh('93.184.216.34')
      return new Response('hello', { headers: { 'content-type': 'text/plain' } })
    })

    const result = await probeHttp('https://public.example.test/ok', 'GET')
    expect(result.status).toBe(200)
    expect(result.body).toBe('hello')
    expect(result.finalUrl).toBe('https://public.example.test/ok')
  })
})
