/**
 * The panel's API helpers against a stubbed fetch: the probe's credential rules, its failure modes and
 * the ping sampler that reports partial success.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DOWNLOAD_PATH } from '@shared/tools/network-panel/types'
import { networkPanelApi, probeAddress, samplePings } from './api'

function streamOf(...chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  })
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('probeAddress', () => {
  it('probes the built-in download endpoint with credentials', async () => {
    const fetchMock = vi.fn(async () => new Response(streamOf(new Uint8Array(8)), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(probeAddress(`${DOWNLOAD_PATH}?x=1`)).resolves.toBe(true)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(`${DOWNLOAD_PATH}?bytes=1048576&_np=probe`)
    expect(init.credentials).toBe('same-origin')
    expect(init.mode).toBe('same-origin')
    expect(init.cache).toBe('no-store')
  })

  it('probes a custom same-origin path without credentials', async () => {
    const fetchMock = vi.fn(async () => new Response(streamOf(new Uint8Array(8)), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(probeAddress('/custom/download')).resolves.toBe(true)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/custom/download')
    expect(init.credentials).toBe('omit')
    expect(init.mode).toBe('same-origin')
  })

  it('probes an external address with CORS and no credentials', async () => {
    const fetchMock = vi.fn(async () => new Response(streamOf(new Uint8Array(8)), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(probeAddress('https://example.com/file')).resolves.toBe(true)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://example.com/file')
    expect(init.mode).toBe('cors')
    expect(init.credentials).toBe('omit')
  })

  it('rejects error statuses, missing bodies, empty streams and thrown fetches', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 403 })))
    await expect(probeAddress('/x')).resolves.toBe(false)

    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })))
    await expect(probeAddress('/x')).resolves.toBe(false)

    vi.stubGlobal('fetch', vi.fn(async () => new Response(streamOf(), { status: 200 })))
    await expect(probeAddress('/x')).resolves.toBe(false)

    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network down') }))
    await expect(probeAddress('/x')).resolves.toBe(false)
  })

  it('still succeeds when cancelling the reader throws', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(8))
      },
      cancel() {
        throw new Error('cancel raced close')
      },
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 200 })))
    await expect(probeAddress('/x')).resolves.toBe(true)
  })
})

describe('samplePings', () => {
  it('keeps successful samples when some attempts fail', async () => {
    const ping = vi.spyOn(networkPanelApi, 'ping')
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(12)
      .mockResolvedValueOnce(18)
    await expect(samplePings(3)).resolves.toEqual([12, 18])
    expect(ping).toHaveBeenCalledTimes(3)
  })

  it('throws only when every attempt failed', async () => {
    const ping = vi.spyOn(networkPanelApi, 'ping').mockRejectedValue(new Error('offline'))
    await expect(samplePings(2)).rejects.toThrow('offline')
    expect(ping).toHaveBeenCalledTimes(2)
  })
})