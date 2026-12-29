/**
 * Official Kuwo stream resolution.
 *
 * Uses the official signed mobile endpoint and accepts only clear audio containers from Kuwo hosts.
 * Every candidate is range-probed so HTML error pages and short spoken notices are rejected before
 * they can reach the player. No third-party decrypting mirror is consulted.
 */
import { providerFetch, providerJson } from '../http'
import { MusicProviderError, type MusicStreamSource } from '../types'
import { logger } from '../../../lib/logger'

const KUWO_REFERER = 'https://www.kuwo.cn/'
const SIGNED_ENDPOINT = 'https://nmobi.kuwo.cn/mobi.s'
const SIGNED_SOURCES = [
  'kwplayerhd_ar_4.3.0.8_tianbao_T1A_qirui.apk',
  'kwplayercar_ar_6.0.0.9_B_jiakong_vh.apk',
]
const CLEAR_FORMATS = new Set(['mp3', 'flac', 'm4a', 'ogg', 'wav', 'ape'])
const MIN_AUDIO_BYTES = 131_072
const NOTICE_SIZES = new Set([252_992, 208_879])

interface KuwoSignedResponse {
  code?: number
  data?: {
    url?: string
    format?: string
    bitrate?: number
    duration?: number
  }
}

export function audioHeaderMatches(bytes: Uint8Array, expectedFormat = ''): boolean {
  if (bytes.length < 4) return false
  const ascii = (start: number, text: string): boolean =>
    Array.from(text).every((char, index) => bytes[start + index] === char.charCodeAt(0))
  const prefix = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 64))).trimStart().toLowerCase()
  if (prefix.startsWith('<html') || prefix.startsWith('<!doctype') || prefix.startsWith('<?xml') || prefix.startsWith('{')) return false
  if (expectedFormat === 'flac') return ascii(0, 'fLaC')
  return ascii(0, 'fLaC') || ascii(0, 'ID3') || ascii(0, 'OggS') || ascii(0, 'RIFF')
    || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0)
    || (bytes.length >= 8 && ascii(4, 'ftyp'))
}

export function parseContentRangeTotal(raw: string | null): number | null {
  const total = /\/(\d+)\s*$/.exec(raw ?? '')?.[1]
  return total ? Number(total) : null
}

async function probeKuwoAudioLink(url: string): Promise<boolean> {
  try {
    const response = await providerFetch(url, {
      headers: { Range: 'bytes=0-63', Referer: KUWO_REFERER },
      userAgent: 'Mozilla/5.0',
      timeoutMs: 5_000,
    })
    if (response.status !== 200 && response.status !== 206) {
      await response.body?.cancel().catch(() => undefined)
      return false
    }
    const total = parseContentRangeTotal(response.headers.get('Content-Range'))
    if (total !== null && (total < MIN_AUDIO_BYTES || NOTICE_SIZES.has(total))) {
      await response.body?.cancel().catch(() => undefined)
      return false
    }
    const reader = response.body?.getReader()
    if (!reader) return false
    const { value } = await reader.read()
    await reader.cancel().catch(() => undefined)
    const bytes = value?.subarray(0, 64) ?? new Uint8Array()
    return audioHeaderMatches(bytes)
  } catch (error) {
    logger.debug('music/providers/kuwo', '[inkstone] Kuwo stream probe failed:', error)
    return false
  }
}

function tiersForQuality(quality: string): Array<{ br: string; tier: string }> {
  if (quality === 'lossless' || quality === 'hires' || quality === 'jymaster') {
    return [
      { br: '2000kflac', tier: 'lossless' },
      { br: '320kmp3', tier: 'exhigh' },
      { br: '128kmp3', tier: 'standard' },
    ]
  }
  if (quality === 'exhigh' || quality === 'higher') {
    return [
      { br: '320kmp3', tier: 'exhigh' },
      { br: '128kmp3', tier: 'standard' },
    ]
  }
  return [
    { br: '128kmp3', tier: 'standard' },
    { br: '320kmp3', tier: 'exhigh' },
  ]
}

export async function resolveKuwoStream(providerId: string, quality = 'standard'): Promise<MusicStreamSource> {
  const cleanId = providerId.replace(/^MUSIC_/i, '')
  if (!/^\d+$/.test(cleanId)) throw new MusicProviderError(400, 'not_found', 'Invalid Kuwo track id')
  const candidates = tiersForQuality(quality)
  for (const sourceName of SIGNED_SOURCES) {
    for (const candidate of candidates) {
      const url = new URL(SIGNED_ENDPOINT)
      url.searchParams.set('f', 'web')
      url.searchParams.set('type', 'convert_url_with_sign')
      url.searchParams.set('br', candidate.br)
      url.searchParams.set('rid', cleanId)
      url.searchParams.set('source', sourceName)
      url.searchParams.set('user', '0')
      let body: KuwoSignedResponse
      try {
        body = await providerJson<KuwoSignedResponse>(url.toString(), {
          headers: { Referer: KUWO_REFERER },
          userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
          timeoutMs: 8_000,
        })
      } catch (error) {
        logger.debug('music/providers/kuwo', '[inkstone] Kuwo stream response could not be decoded:', error)
        continue
      }
      const rawLink = body.data?.url?.trim() ?? ''
      const reportedFormat = (body.data?.format ?? '').trim().toLowerCase()
      if (body.code !== 200 || !rawLink || Number(body.data?.bitrate ?? 0) <= 1 || !CLEAR_FORMATS.has(reportedFormat)) continue
      if (candidate.tier === 'lossless' && reportedFormat !== 'flac') continue
      let link: URL
      try {
        link = new URL(rawLink.replace(/^http:\/\//i, 'https://'))
      } catch (error) {
        logger.debug('music/providers/kuwo', '[inkstone] Kuwo stream link was rejected:', error)
        continue
      }
      if (link.protocol !== 'https:' || !/(^|\.)kuwo\.cn$/i.test(link.hostname)) continue
      if (!(await probeKuwoAudioLink(link.toString()))) continue
      const format = link.pathname.toLowerCase().endsWith('.flac') ? 'flac' : reportedFormat
      const fellBack = candidate.tier !== quality
      return {
        url: link.toString(),
        expiresAt: Date.now() + 10 * 60_000,
        format,
        bitrate: Number(body.data?.bitrate ?? 0) * 1000 || null,
        size: null,
        quality: candidate.tier,
        level: candidate.tier,
        ...(fellBack ? { actualQuality: candidate.tier, fallbackFrom: quality } : {}),
        gain: 0,
        peak: 0,
        freeTrial: false,
        headers: { Referer: KUWO_REFERER, 'User-Agent': 'Mozilla/5.0' },
      }
    }
  }
  throw new MusicProviderError(502, 'source_unavailable', 'Kuwo has no playable official stream for this track')
}
