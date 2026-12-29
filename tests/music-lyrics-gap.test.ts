// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { strToU8, zlibSync } from 'fflate'
import { convertQrcText, decodeKrcBase64, extractQrcLyricText, parseKrcText } from '../src/shared/music/lyric-decode'
import { isConfidentLyricMatch, rankLyricCandidates, rankConfidentLyricCandidates, scoreLyricCandidate } from '../src/shared/music/lyric-match'
import type { MusicTrack } from '../src/shared/music/model'

const KRC_KEY = new Uint8Array([64, 71, 97, 119, 94, 50, 116, 71, 81, 54, 49, 45, 206, 210, 110, 105])

function encodeKrc(text: string): string {
  const compressed = zlibSync(strToU8(text))
  const body = new Uint8Array(compressed.length)
  for (let index = 0; index < compressed.length; index++) body[index] = compressed[index]! ^ KRC_KEY[index % KRC_KEY.length]!
  const bytes = new Uint8Array(4 + body.length)
  bytes.set([0, 0, 0, 0])
  bytes.set(body, 4)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

describe('lyric decoders', () => {
  it('decodes KRC base64 into enhanced timed lines and translation', () => {
    const raw = [
      '[0,1000]<0,500,0>Hello <500,500,0>world',
      '[language:{"content":[{"type":1,"lyricContent":"[0,1000]<0,1000,0>你好世界"}]}]',
    ].join('\n')
    const decoded = decodeKrcBase64(encodeKrc(raw))
    expect(decoded?.yrc).toBe('[0,1000](0,500,0)Hello (500,500,0)world')
    expect(decoded?.tlyric).toContain('[0]你好世界')
    expect(parseKrcText('not a lyric')).toBeNull()
  })

  it('extracts and converts plain QRC XML lyrics', () => {
    const xml = '<Qrc><LyricContent>[1000,2000]Hi (1000,500) there (1500,1500)</LyricContent></Qrc>'
    expect(extractQrcLyricText(xml)).toBe('[1000,2000]Hi (1000,500) there (1500,1500)')
    expect(convertQrcText('[1000,2000]Hi (1000,500) there (1500,1500)')).toBe('[1000,2000](1000,500,0)Hi (1500,1500,0) there ')
    expect(convertQrcText('not qrc')).toBeNull()
  })
})

describe('lyric candidate scoring', () => {
  it('prefers exact studio matches and penalizes variants', () => {
    const track = {
      title: '夜曲',
      artists: [{ id: '1', name: '周杰伦' }],
      album: '十一月的萧邦',
      durationMs: 226_000,
    }
    const exact = { ...track, providerId: '1', provider: 'netease' as const, kind: 'song' as const }
    const live = { ...exact, providerId: '2', title: '夜曲 (Live)' }
    const dj = { ...exact, providerId: '3', title: '夜曲 DJ' }
    const ranked = rankLyricCandidates(track, [live, dj, exact] as unknown as MusicTrack[])
    expect(ranked[0]?.providerId).toBe('1')
    expect(scoreLyricCandidate(track, exact)).toBeGreaterThan(scoreLyricCandidate(track, live))
    expect(ranked.some((item) => item.providerId === '2')).toBe(true)
  })

  it('accepts an exact title and close duration when the local track has no artist tags', () => {
    const track = { title: '月光', artists: [], album: '', durationMs: 180_000 }
    const candidateOf = (providerId: string, durationMs: number) => ({
      provider: 'netease' as const,
      providerId,
      title: '月光',
      artists: [{ id: 'artist-online', name: 'Somebody' }],
      album: '',
      durationMs,
    })
    const close = candidateOf('close', 181_000)
    const far = candidateOf('far', 210_000)
    const scoredClose = {
      ...close,
      artists: ['Somebody'],
      score: scoreLyricCandidate(track, close),
    }
    const scoredFar = {
      ...far,
      artists: ['Somebody'],
      score: scoreLyricCandidate(track, far),
    }
    expect(isConfidentLyricMatch(track, scoredClose)).toBe(true)
    expect(isConfidentLyricMatch(track, scoredFar)).toBe(false)
    expect(rankConfidentLyricCandidates(track, [scoredFar, scoredClose]).map((item) => item.providerId)).toEqual(['close'])
  })
})