// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GithubSearchQuerySchema } from '../src/shared/development/github/schemas'
import { ApiError } from '../src/worker/lib/errors'
import { githubJson, GITHUB_API_VERSION } from '../src/worker/development/github/github-http'
import { searchRepositoriesByQuery } from '../src/worker/development/github/github-repos'
import { probeMirrors } from '../src/worker/development/github/mirrors'
import { assertPublicImageHttps } from '../src/worker/cloudflare/catalog'

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('GitHub HTTP governance', () => {
  it('pins the API version and reuses cached bytes on a conditional 304', async () => {
    const requests: Array<{ url: string; init?: RequestInit }> = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: String(input), init })
      if (requests.length === 1) return json({ value: 1 }, 200, { etag: '"v1"' })
      if (requests.length === 2) return new Response(null, { status: 304, headers: { etag: '"v1"' } })
      return json({ value: 2 }, 200, { etag: '"v2"' })
    })
    vi.stubGlobal('fetch', fetchMock)

    const first = await githubJson<{ value: number }>('/governance/etag', { token: 'token-a' })
    const second = await githubJson<{ value: number }>('/governance/etag', { token: 'token-a' })
    expect(first.data).toEqual({ value: 1 })
    expect(second.data).toEqual({ value: 1 })
    expect(second.status).toBe(304)
    expect(requests).toHaveLength(2)
    expect(new Headers(requests[0]!.init?.headers).get('x-github-api-version')).toBe(GITHUB_API_VERSION)
    expect(new Headers(requests[1]!.init?.headers).get('if-none-match')).toBe('"v1"')

    await githubJson('/governance/etag', { token: 'token-b' })
    expect(requests).toHaveLength(3)
    expect(new Headers(requests[2]!.init?.headers).get('if-none-match')).toBeNull()
  })

  it('retries transient GET failures with a bound and never retries writes', async () => {
    let calls = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls += 1
      if (calls === 1) throw new TypeError('network down')
      if (calls === 2) return json({ message: 'down' }, 500)
      return json({ value: 2 })
    }))
    const result = await githubJson<{ value: number }>('/governance/retry', { token: 'retry-token' })
    expect(result.data).toEqual({ value: 2 })
    expect(calls).toBe(3)

    let writeCalls = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      writeCalls += 1
      return json({ message: 'down' }, 500)
    }))
    await expect(githubJson('/governance/write', { method: 'POST', body: { value: 1 } })).rejects.toBeInstanceOf(ApiError)
    expect(writeCalls).toBe(1)
  })

  it('logs retries without tokens or query text', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    let calls = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls += 1
      if (calls === 1) return json({ message: 'down' }, 500)
      return json({ value: 4 })
    }))
    await githubJson('/search/repositories?q=private-search', { token: 'private-token' })
    expect(warn).toHaveBeenCalledWith('[inkstone] GitHub request retry', {
      operation: 'search',
      attempt: 1,
      status: 500,
      retryAfterMs: expect.any(Number),
    })
    expect(JSON.stringify(warn.mock.calls)).not.toContain('private-search')
    expect(JSON.stringify(warn.mock.calls)).not.toContain('private-token')
  })

  it('honors a short Retry-After and does not sleep beyond the retry bound', async () => {
    let calls = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls += 1
      if (calls === 1) return json({ message: 'slow down' }, 429, { 'retry-after': '0' })
      return json({ value: 3 })
    }))
    await expect(githubJson('/governance/retry-after', { token: 'retry-after-token' }))
      .resolves.toMatchObject({ data: { value: 3 } })
    expect(calls).toBe(2)

    let longWaitCalls = 0
    vi.stubGlobal('fetch', vi.fn(async () => {
      longWaitCalls += 1
      return json({ message: 'slow down' }, 429, { 'retry-after': '100' })
    }))
    await expect(githubJson('/governance/retry-after-long', { token: 'retry-after-long-token' }))
      .rejects.toMatchObject({ status: 429, code: 'github_rate_limited' })
    expect(longWaitCalls).toBe(1)
  })

  it('maps validation failures and accepted permissions to actionable errors', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ message: 'Invalid repo qualifier' }, 422)))
    await expect(githubJson('/search/repositories?q=repo%3Aprivate', { token: 'validation-token' }))
      .rejects.toMatchObject({ status: 400, code: 'github_invalid_query', message: expect.stringContaining('Invalid repo qualifier') })

    vi.stubGlobal('fetch', vi.fn(async () => json({ message: 'Forbidden' }, 403, {
      'x-accepted-github-permissions': 'gists=write; contents=read',
    })))
    await expect(githubJson('/gists', { token: 'permission-token' }))
      .rejects.toMatchObject({
        status: 403,
        code: 'github_forbidden',
        details: { acceptedPermissions: [{ permission: 'gists', level: 'write' }, { permission: 'contents', level: 'read' }] },
      })
  })
})

describe('GitHub search contract', () => {
  it('rejects result ranges beyond 1000 before requesting GitHub', async () => {
    expect(GithubSearchQuerySchema.safeParse({ page: 40, per_page: 100 }).success).toBe(false)
    expect(GithubSearchQuerySchema.safeParse({ page: 10, per_page: 100 }).success).toBe(true)
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(searchRepositoriesByQuery('react', null, 'desc', 11, 100, 'range-token'))
      .rejects.toMatchObject({ status: 400, code: 'github_invalid_query' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('preserves incomplete_results from GitHub', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ total_count: 100, incomplete_results: true, items: [] })))
    const result = await searchRepositoriesByQuery('react', null, 'desc', 1, 10, 'incomplete-token')
    expect(result).toEqual({ total: 100, incomplete: true, items: [] })
  })
})

describe('GitHub mirror and image DNS governance', () => {
  it('blocks private DNS answers and resolver failures before probing the mirror', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('cloudflare-dns.com')) return Response.json({ Answer: [{ type: 1, data: '127.0.0.1' }] })
      return new Response(null, { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const results = await probeMirrors([{ id: 'private', url: 'https://private.example' }])
    expect(results[0]).toMatchObject({ ok: false, error: 'blocked' })
    expect(fetchMock.mock.calls.some(([input]) => {
      const url = String(input)
      return !url.includes('cloudflare-dns.com') && url.includes('private.example')
    })).toBe(false)

    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('dns down') }))
    await expect(probeMirrors([{ id: 'dns', url: 'https://dns.example' }]))
      .resolves.toEqual([{ id: 'dns', ok: false, status: 0, latencyMs: null, error: 'blocked' }])
  })

  it('rejects custom mirror ports without fetching the target', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const results = await probeMirrors([{ id: 'port', url: 'https://mirror.example:8443' }])
    expect(results[0]).toMatchObject({ ok: false, error: 'blocked' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('fails closed when image DNS resolution fails', async () => {
    await expect(assertPublicImageHttps('https://image.example/a.png', async () => { throw new Error('dns down') }))
      .rejects.toMatchObject({ status: 400 })
  })
})
