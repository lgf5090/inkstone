// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))

import { createQqProvider } from '../src/worker/music/providers/qq/client'
import { createKugouProvider } from '../src/worker/music/providers/kugou/client'

interface VkeyRequestParam {
  filename: string[]
  uin: string
}

let vkeyUrls: string[]
let vkeyFilenames: string[]
let vkeyUins: string[]
let vkeyCookieHeaders: Array<string | undefined>

beforeEach(() => {
  vkeyUrls = []
  vkeyFilenames = []
  vkeyUins = []
  vkeyCookieHeaders = []
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function stubQqResponses(plan: Array<{ purl: string }>): void {
  let index = 0
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url
    if (!url.startsWith('https://u.y.qq.com/cgi-bin/musicu.fcg')) throw new Error('Unexpected URL: ' + url)
    vkeyUrls.push(url)
    vkeyCookieHeaders.push(new Headers(init?.headers).get('cookie') ?? undefined)
    const dataParam = new URL(url).searchParams.get('data') ?? ''
    const parsed = JSON.parse(decodeURIComponent(dataParam)) as { req_0: { param: VkeyRequestParam } }
    const param = parsed.req_0.param
    vkeyFilenames.push(...param.filename)
    vkeyUins.push(param.uin)
    const next = plan[Math.min(index, plan.length - 1)]!
    index += 1
    return Response.json({
      req_0: {
        data: {
          sip: ['https://ws.stream.qqmusic.qq.com/'],
          midurlinfo: [{ purl: next.purl }],
        },
      },
    })
  }))
}

describe('quality contract for QQ and KuGou', () => {
  it('QQ lossless requests .flac built from media_mid and carries Cookie uin', async () => {
    stubQqResponses([{ purl: 'F000media-mid-9.flac' }])
    const provider = createQqProvider('uin=123456789; qqmusic_key=key123')
    const source = await provider.stream('qq-song-1', 'lossless', { mediaMid: 'media-mid-9' })

    expect(vkeyFilenames).toContain('F000media-mid-9.flac')
    expect(vkeyFilenames.every((name) => !name.includes('qq-song-1.'))).toBe(true)
    expect(vkeyUins).toContain('123456789')
    expect(vkeyCookieHeaders[0]).toContain('uin=123456789')
    expect(source.format).toBe('flac')
    expect(source.quality).toBe('lossless')
    expect(source.actualQuality ?? source.quality).toBe('lossless')
    expect(source.fallbackFrom).toBeUndefined()
  })

  it('QQ lossless falls back to M500 mp3 and reports actualQuality and fallbackFrom truthfully', async () => {
    stubQqResponses([{ purl: '' }, { purl: 'M500media-mid-9.mp3' }])
    const provider = createQqProvider('uin=42;')
    const source = await provider.stream('qq-song-1', 'lossless', { mediaMid: 'media-mid-9' })

    expect(vkeyFilenames[0]).toBe('F000media-mid-9.flac')
    expect(vkeyFilenames[1]).toBe('M500media-mid-9.mp3')
    expect(source.url).toContain('M500media-mid-9.mp3')
    expect(source.format).toBe('mp3')
    expect(source.actualQuality).toBe('standard')
    expect(source.fallbackFrom).toBe('lossless')
  })

  it('KuGou selects sqHash for lossless and hqHash for exhigh and labels hash-less fallback', async () => {
    const hashes: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url
      hashes.push(new URL(url).searchParams.get('hash') ?? '')
      return Response.json({
        data: { play_url: 'https://trackergz.kugou.com/play/' + (hashes[hashes.length - 1]) + '.mp3', bitrate: 320000, file_size: 100000 },
      })
    }))

    const provider = createKugouProvider()
    const lossless = await provider.stream('basehash000', 'lossless', { sqHash: 'sqhashABC', hqHash: 'hqhashDEF' })
    expect(hashes[0]).toBe('sqhashABC')
    expect(lossless.quality).toBe('lossless')
    expect(lossless.fallbackFrom).toBeUndefined()

    const exhigh = await provider.stream('basehash000', 'exhigh', { sqHash: 'sqhashABC', hqHash: 'hqhashDEF' })
    expect(hashes[1]).toBe('hqhashDEF')
    expect(exhigh.quality).toBe('exhigh')

    const fallback = await provider.stream('basehash000', 'lossless', { hqHash: 'hqhashDEF' })
    expect(hashes[2]).toBe('hqhashDEF')
    expect(fallback.actualQuality).toBe('exhigh')
    expect(fallback.fallbackFrom).toBe('lossless')
  })
})
