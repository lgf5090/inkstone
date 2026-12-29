import { afterEach, describe, expect, it, vi } from 'vitest'
import { zlibSync } from 'fflate'
import { parseKuwoMinfo, parseKuwoMinfoSize, normalizeKuwoSong, normalizeKuwoCover } from '../src/worker/music/providers/kuwo/normalize'
import { decodeKuwoLyricEnvelope, parseKuwoWordLyric, kuwoScaleFactors } from '../src/worker/music/providers/kuwo/lyrics'
import { createKuwoProvider } from '../src/worker/music/providers/kuwo/client'
import { normalizeMiguSong, parseMiguDuration } from '../src/worker/music/providers/migu/normalize'
import { createMiguProvider } from '../src/worker/music/providers/migu/client'
import { parseLyrics } from '../src/shared/music/lyrics'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))

function kuwoEnvelope(payload: Uint8Array): Uint8Array {
  const header = new TextEncoder().encode('tp=content\r\nver=2\r\n\r\n')
  const out = new Uint8Array(header.length + payload.length)
  out.set(header, 0)
  out.set(payload, header.length)
  return out
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Kuwo official adapter', () => {
  it('parses MINFO sizes and ignores non-playable proprietary suffixes', () => {
    expect(parseKuwoMinfoSize('8.86Mb')).toBe(Math.round(8.86 * 1024 ** 2))
    expect(parseKuwoMinfoSize('bad')).toBeNull()
    const levels = parseKuwoMinfo('mflac: size:20.00Mb,bitrate:999,format:mflac; flac: size:24.50Mb,bitrate:800,format:flac; mp3: size:8.86Mb,bitrate:320,format:mp3')
    expect(levels.map((item) => item.format)).toEqual(['flac', 'mp3'])
    expect(normalizeKuwoCover('120/s4s38/21/1.jpg')).toBe('https://img2.kuwo.cn/star/albumcover/500/s4s38/21/1.jpg')
  })

  it('normalizes search songs without fake artist ids', () => {
    const track = normalizeKuwoSong({
      MUSICRID: 'MUSIC_12345',
      SONGNAME: '测试歌',
      ARTIST: '歌手A&歌手B',
      ALBUM: '专辑',
      DURATION: '236',
      MINFO: 'flac: size:20.00Mb,bitrate:800,format:flac; mp3: size:8.00Mb,bitrate:320,format:mp3',
      web_albumpic_short: '120/a/b.jpg',
    })
    expect(track).toMatchObject({ provider: 'kuwo', providerId: '12345', format: 'flac', durationMs: 236_000 })
    expect(track?.artists.map((artist) => artist.id)).toEqual(['', ''])
    expect(track?.size).toBe(Math.round(20 * 1024 ** 2))
  })

  it('converts Kuwo word lyric scale tags and separates zero-duration translations', () => {
    const raw = [
      '[kuwo:057]',
      '[ti:标题]',
      '[00:04.990]<1996,-1996>你<3091,-843>好',
      '[00:10.000]<0,0>Hello',
    ].join('\r\n')
    const parsed = parseKuwoWordLyric(raw)
    expect(parsed).not.toBeNull()
    expect(parsed!.tlyric).toContain(']Hello')
    const lines = parseLyrics(parsed!.yrc)
    expect(lines.ok && lines.data.lines.length).toBe(1)
    if (lines.ok) {
      expect(lines.data.lines[0]!.words.length).toBe(2)
      expect(lines.data.lines[0]!.words[0]!.startTime).toBe(4990)
    }
  })

  it('decodes a standard Kuwo zlib envelope and exposes stream/lyric through the provider', async () => {
    const text = '[00:00.00]First line\r\n[00:05.00]Second line\r\n'
    const lrcBytes = new TextEncoder().encode(text)
    const compressed = zlibSync(lrcBytes)
    const envelope = kuwoEnvelope(compressed)
    const streamBytes = new Uint8Array(64)
    streamBytes.set([0x49, 0x44, 0x33, 0x04])
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('newlyric.lrc')) {
        // Non-word response contains no [kuwo:] marker, so the decoder rejects the inner layer and falls back.
        return new Response(envelope.buffer as ArrayBuffer, { status: 200 })
      }
      if (url.includes('nmobi.kuwo.cn/mobi.s')) {
        return Response.json({ code: 200, data: { url: 'http://car-er.kuwo.cn/song.mp3?bitrate$320', format: 'mp3', bitrate: 320 } })
      }
      if (url.startsWith('https://car-er.kuwo.cn/song.mp3')) {
        expect(init?.headers && new Headers(init.headers).get('Range')).toBe('bytes=0-63')
        return new Response(streamBytes, { status: 206, headers: { 'Content-Range': 'bytes 0-63/5000000' } })
      }
      throw new Error(`Unexpected URL ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const provider = createKuwoProvider()
    const lyric = await provider.lyrics('456593448')
    expect(lyric.lyric?.lrc).toContain('First line')
    expect(lyric.hasWordByWord).toBe(false)
    const stream = await provider.stream('456593448', 'standard')
    expect(stream.url.startsWith('https://car-er.kuwo.cn/')).toBe(true)
    expect(stream.format).toBe('mp3')
  })
})

describe('Migu official adapter', () => {
  it('parses durations and normalizes official search rows', () => {
    expect(parseMiguDuration('00:04:28')).toBe(268_000)
    const track = normalizeMiguSong({
      id: '1104857264',
      copyrightId: '64046801861',
      name: '小幸运',
      singers: [{ id: '1212', name: '薛之谦' }, { id: '1002385686', name: '欧阳娜娜' }],
      albums: [{ id: '1104857262', name: '我们的挑战' }],
      img3: 'https://d.musicapp.migu.cn/a.webp',
      rateFormats: [{ formatType: 'PQ', size: '4281785' }],
    })
    expect(track).toMatchObject({ provider: 'migu', providerId: '1104857264:64046801861', format: 'mp3', size: 4_281_785 })
  })

  it('degrades from VIP-blocked HQ dialog to playable PQ stream and loads official LRC', async () => {
    const lrc = '[00:00.00]小幸运\r\n[00:04.00]我听见雨滴落在青青草地\r\n'
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('strategy/listen-url/v2.4')) {
        if (url.includes('toneFlag=HQ')) {
          return Response.json({ code: '000000', data: { dialogInfo: { text: '登录后免费试听' }, cannotCode: '440003' } })
        }
        return Response.json({ code: '000000', data: { url: 'http://freetyst.nf.migu.cn/music/song.mp3?channelid=02', freeListenType: '0' } })
      }
      if (url.includes('resourceinfo.do')) {
        return Response.json({ code: '000000', resource: [{ songId: '1104857264', copyrightId: '64046801861', lrcUrl: 'https://d.musicapp.migu.cn/lyric.lrc' }] })
      }
      if (url.endsWith('/lyric.lrc')) return new Response(lrc, { status: 200 })
      throw new Error(`Unexpected URL ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const provider = createMiguProvider()
    const stream = await provider.stream('1104857264:64046801861', 'exhigh')
    expect(stream.url).toBe('https://freetyst.nf.migu.cn/music/song.mp3?channelid=02')
    expect(stream.actualQuality).toBe('standard')
    expect(stream.fallbackFrom).toBe('exhigh')
    const lyrics = await provider.lyrics('1104857264:64046801861')
    expect(lyrics.lyric?.lrc).toContain('青青草地')
  })

  it('uses search_all.do for Migu song search with encoded payload', async () => {
    const fetchMock = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => Response.json({
      code: '000000',
      songResultData: { totalCount: 1, result: [{ id: '99', copyrightId: '100', name: '歌', singers: [{ name: '人' }] }] },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const provider = createMiguProvider()
    const result = await provider.search({ type: 'song', keywords: '小幸运', limit: 10, offset: 0 })
    expect(result.tracks[0]?.provider).toBe('migu')
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('search_all.do')
  })
})

describe("Kuwo MINFO dirty vectors and kuwo scale edge cases (report section 7 acceptance)", () => {
  it("handles 43.64Mb, 999.06Kb, zpMb, empty, negative and extreme size inputs without throwing or failing other levels", () => {
    expect(parseKuwoMinfoSize("43.64Mb")).toBe(Math.round(43.64 * 1024 ** 2))
    expect(parseKuwoMinfoSize("999.06Kb")).toBe(Math.round(999.06 * 1024))
    expect(parseKuwoMinfoSize("zpMb")).toBeNull()
    expect(parseKuwoMinfoSize("")).toBeNull()
    expect(parseKuwoMinfoSize("-12Mb")).toBeNull()
    const extreme = "9".repeat(400) + "Mb"
    expect(parseKuwoMinfoSize(extreme)).toBeNull()
    const dirtyValues = ["43.64Mb", "999.06Kb", "zpMb", "", "-5Mb", extreme]
    for (const dirty of dirtyValues) {
      const minfo = "flac: size:" + dirty + ",bitrate:800,format:flac; mp3: size:8.00Mb,bitrate:320,format:mp3"
      let levels: ReturnType<typeof parseKuwoMinfo> = []
      expect(() => { levels = parseKuwoMinfo(minfo) }).not.toThrow()
      expect(levels.some((level) => level.format === "mp3" && level.sizeBytes === Math.round(8 * 1024 ** 2))).toBe(true)
      const song = normalizeKuwoSong({ MUSICRID: "123456", SONGNAME: "Dirty size song", ARTIST: "Artist", MINFO: minfo })
      expect(song).not.toBeNull()
      expect(song!.provider).toBe("kuwo")
    }
  })

  it("scales [kuwo:110] via octal 72 to a=7, b=2 and falls back safely on [kuwo:0]", () => {
    expect(kuwoScaleFactors("[kuwo:110]\n[00:00.00]<140,0>\u5b57")).toEqual({ a: 7, b: 2 })
    const scaled = parseKuwoWordLyric("[kuwo:110]\n[00:00.000]<140,0>\u5b57")
    expect(scaled).not.toBeNull()
    const lines = parseLyrics(scaled!.yrc)
    expect(lines.ok).toBe(true)
    if (lines.ok) {
      const words = lines.data.lines[0]!.words
      expect(words).toHaveLength(1)
      expect(words[0]!.startTime).toBe(10)
      expect(words[0]!.startTime + words[0]!.duration).toBe(45)
    }
    expect(kuwoScaleFactors("[kuwo:0]\n[00:00.00]<140,0>\u5b57")).toEqual({ a: 1, b: 1 })
    const zero = parseKuwoWordLyric("[kuwo:0]\n[00:00.000]<140,0>\u5b57")
    expect(zero).not.toBeNull()
    expect(zero!.yrc).not.toContain("NaN")
    expect(zero!.yrc).not.toContain("Infinity")
  })
})
