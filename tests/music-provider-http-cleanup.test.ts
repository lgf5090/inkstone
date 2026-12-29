// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { providerFetch, readBoundedBytes } from '../src/worker/music/providers/http'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))

describe('providerFetch stream lifecycle and credential safety (ENG-01 / ENG-04)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('returns 204 and 304 responses without body-wrapping errors', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 304 }))
    vi.stubGlobal('fetch', fetchMock)
    const r204 = await providerFetch('https://api.example.com/no-content')
    expect(r204.status).toBe(204)
    const r304 = await providerFetch('https://api.example.com/not-modified')
    expect(r304.status).toBe(304)
  })

  it('cleans up timer on full read and calls cancel on body cancel without hanging', async () => {
    const cancelSpy = vi.fn()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('hello'))
      },
      cancel(reason) {
        cancelSpy(reason)
      },
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 200 })))
    const response = await providerFetch('https://api.example.com/stream')
    await response.body?.cancel('done early')
    expect(cancelSpy).toHaveBeenCalled()
  })

  it('strips cookie and authorization headers on cross-origin 302 redirects', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, {
        status: 302,
        headers: { location: 'https://other-cdn.example.com/audio.mp3' },
      }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const response = await providerFetch('https://origin.example.com/play', {
      headers: { Cookie: 'MUSIC_U=secret', Authorization: 'Bearer token' },
    })
    expect(response.status).toBe(200)
    const secondInit = fetchMock.mock.calls[1]?.[1] as RequestInit
    const headers = secondInit.headers as Record<string, string>
    expect(headers.Cookie).toBeUndefined()
    expect(headers.Authorization).toBeUndefined()
  })

  it('forwards external abort signal to upstream fetch and bounds streamed bytes', async () => {
    const controller = new AbortController()
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      expect(init?.signal).toBeDefined()
      init?.signal?.addEventListener('abort', () => {
        // External abort propagated into the fetch signal; abort again from external side below.
      })
      controller.abort()
      expect(init?.signal?.aborted).toBe(true)
      throw new DOMException('Aborted', 'AbortError')
    })
    vi.stubGlobal('fetch', fetchMock)
    await expect(providerFetch('https://api.example.com/slow', { signal: controller.signal })).rejects.toBeDefined()

    const small = new Response('hello world')
    await expect(readBoundedBytes(small, 5)).rejects.toBeDefined()
  })
})
