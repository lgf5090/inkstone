// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))
vi.mock('../src/shared/music/lyric-decode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/music/lyric-decode')>()
  return {
    ...actual,
    decodeKrcBase64: vi.fn(() => currentDecoded),
  }
})

let currentDecoded: { yrc: string; tlyric: string } | null = null

import { createKugouProvider } from '../src/worker/music/providers/kugou/client'
import { musicSourceCapabilities } from '../src/worker/music/providers/capabilities'

const YRC = '[1000,2000](0,300,0)Hello (300,400,0)world\n[4000,2000](0,400,0)Second (400,500,0)line'

afterEach(() => {
  currentDecoded = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function stubLyricsDownload(downloadPayload: Record<string, unknown>): void {
  const fetchMock = vi.fn(async (input: unknown) => {
    const url = String(input)
    if (url.includes('krcs.kugou.com/search')) {
      return Response.json({ candidates: [{ id: 'cid-1', accesskey: 'ak-1' }] })
    }
    if (url.includes('krcs.kugou.com/download')) {
      return Response.json(downloadPayload)
    }
    throw new Error(`Unexpected fetch: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
}

describe('Kugou lyric field separation (SRC-10)', () => {
  it('fixture 1: yrc + original LRC + translation keeps three channels independent', async () => {
    currentDecoded = { yrc: YRC, tlyric: '[00:01.00]你好世界\n[00:04.00]第二行' }
    stubLyricsDownload({ content: 'encrypted', decodeContent: '[00:01.00]Hello world\n[00:04.00]Second line' })
    const result = await createKugouProvider().lyrics('hash1')
    expect(result.lyric?.lrc).toBe('[00:01.00]Hello world\n[00:04.00]Second line')
    expect(result.lyric?.lrc).not.toContain('你好世界')
    expect(result.lyric?.tlyric).toContain('你好世界')
    expect(result.lyric?.yrc).toBe(YRC)
    expect(result.hasTranslation).toBe(true)
    expect(result.hasWordByWord).toBe(true)
  })

  it('fixture 2: yrc without decodeContent synthesizes original line LRC without word tags and never falls back to tlyric', async () => {
    currentDecoded = { yrc: YRC, tlyric: '[00:01.00]你好世界' }
    stubLyricsDownload({ content: 'encrypted' })
    const result = await createKugouProvider().lyrics('hash2')
    expect(result.lyric?.lrc).toContain('Hello world')
    expect(result.lyric?.lrc).toMatch(/^\[00:01\.00\]/)
    expect(result.lyric?.lrc).not.toContain('(')
    expect(result.lyric?.lrc).not.toContain('你好世界')
    expect(result.lyric?.tlyric).toContain('你好世界')
    expect(result.lyric?.yrc).toBe(YRC)
  })

  it('fixture 3: pure line LRC returns original only with empty translation and word lyrics', async () => {
    currentDecoded = null
    stubLyricsDownload({ decodeContent: '[00:05.00]Only line lyric' })
    const result = await createKugouProvider().lyrics('hash3')
    expect(result.lyric?.lrc).toBe('[00:05.00]Only line lyric')
    expect(result.lyric?.tlyric).toBe('')
    expect(result.lyric?.yrc).toBe('')
    expect(result.hasTranslation).toBe(false)
    expect(result.hasWordByWord).toBe(false)
  })

  it('SRC-09: Bilibili does not advertise lyrics capability', () => {
    expect(musicSourceCapabilities('bilibili').lyrics).toBe(false)
  })
})
