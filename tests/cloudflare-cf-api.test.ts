// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cfFetch, cfFetchAllDetailed } from '../src/worker/cloudflare/cf-api'
import { stubCloudflare } from './cloudflare-fixtures'

const auth = { auth_type: 'token' as const, api_token: 'token-a' }

function pageBody(page: number, totalPages: number): Response {
  return Response.json({
    success: true,
    errors: [],
    result: [{ id: `item-${page}` }],
    result_info: { page, total_pages: totalPages },
  })
}

afterEach(() => vi.unstubAllGlobals())

describe('cfFetchAllDetailed', () => {
  it('reports truncation when the page cap stops before the last page', async () => {
    const pages: number[] = []
    stubCloudflare((url) => {
      const page = Number(url.searchParams.get('page') ?? '1')
      pages.push(page)
      return pageBody(page, 21)
    })

    const result = await cfFetchAllDetailed<{ id: string }>(auth, '/zones')
    expect(result.items).toHaveLength(20)
    expect(result.truncated).toBe(true)
    expect(pages).toHaveLength(20)
  })

  it('does not report truncation when the last page was read', async () => {
    stubCloudflare((url) => pageBody(Number(url.searchParams.get('page') ?? '1'), 20))

    const result = await cfFetchAllDetailed<{ id: string }>(auth, '/zones')
    expect(result.items).toHaveLength(20)
    expect(result.truncated).toBe(false)
  })
})

describe('cfFetch cancellation', () => {
  it('reports a caller abort as cancellation, not as an upstream timeout', async () => {
    stubCloudflare(() => {
      throw new DOMException('Aborted', 'AbortError')
    })
    const controller = new AbortController()
    controller.abort()

    await expect(cfFetch(auth, '/user', { signal: controller.signal })).rejects.toMatchObject({
      status: 400,
      code: 'client_closed_request',
    })
  })

  it('reports the internal timeout as an upstream timeout', async () => {
    stubCloudflare((_url, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    }))

    await expect(cfFetch(auth, '/user', { timeoutMs: 5 })).rejects.toMatchObject({
      status: 502,
      code: 'cloudflare_upstream',
      message: expect.stringContaining('did not answer in time'),
    })
  })
})
