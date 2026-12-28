/**
 * Official Migu strategy listen-url resolver.
 *
 * Anonymous playback is only claimed when the strategy response returns `code: 000000` with a real
 * CDN URL. VIP/login prompts arrive with code 000000 but a `dialogInfo` object and no URL and are
 * rejected. Candidate tiers degrade in order and report `actualQuality`/`fallbackFrom` truthfully.
 */
import { providerJson } from '../http'
import { MusicProviderError, type MusicStreamSource } from '../types'
import { parseMiguProviderId } from './normalize'

const LISTEN_ENDPOINT = 'https://app.c.nf.migu.cn/MIGUM2.0/strategy/listen-url/v2.4'
const TONE_RESOURCE_TYPE: Record<string, string> = { LQ: '3', PQ: '2', HQ: '2', SQ: 'E' }
const TIER_FOR_TONE: Record<string, string> = { LQ: 'standard', PQ: 'standard', HQ: 'exhigh', SQ: 'lossless' }
const BITRATE_FOR_TONE: Record<string, number> = { LQ: 64_000, PQ: 128_000, HQ: 320_000, SQ: 999_000 }

interface MiguListenResponse {
  code?: string
  info?: string
  data?: {
    url?: string
    audioFormatType?: string
    freeListenType?: string
    dialogInfo?: unknown
    cannotCode?: string
  }
}

function toneCandidates(quality: string): string[] {
  if (quality === 'lossless' || quality === 'hires' || quality === 'jymaster') return ['SQ', 'HQ', 'PQ']
  if (quality === 'exhigh' || quality === 'higher') return ['HQ', 'PQ']
  return ['PQ', 'LQ']
}

export async function resolveMiguStream(providerId: string, quality = 'standard'): Promise<MusicStreamSource> {
  const { songId } = parseMiguProviderId(providerId)
  if (!/^\d+$/.test(songId)) throw new MusicProviderError(400, 'not_found', 'Invalid Migu track id')
  for (const tone of toneCandidates(quality)) {
    const resourceType = TONE_RESOURCE_TYPE[tone] ?? '2'
    const url = `${LISTEN_ENDPOINT}?netType=01&resourceType=${resourceType}&songId=${encodeURIComponent(songId)}&toneFlag=${tone}`
    let body: MiguListenResponse
    try {
      body = await providerJson<MiguListenResponse>(url, {
        headers: { channel: '014000D', Referer: 'https://h5.nf.migu.cn/' },
        userAgent: 'okhttp/3.12.12',
        timeoutMs: 10_000,
      })
    } catch {
      continue
    }
    const streamUrlRaw = body.data?.url?.trim() ?? ''
    if (body.code !== '000000' || !streamUrlRaw || body.data?.dialogInfo || body.data?.cannotCode) continue
    let streamUrl: URL
    try {
      streamUrl = new URL(streamUrlRaw.replace(/^http:\/\//i, 'https://'))
    } catch {
      continue
    }
    const hostname = streamUrl.hostname.toLowerCase()
    if (streamUrl.protocol !== 'https:' || (!hostname.endsWith('.migu.cn') && hostname !== 'migu.cn')) continue
    const ext = /\.([a-z0-9]{2,5})$/i.exec(streamUrl.pathname)?.[1]?.toLowerCase() ?? 'mp3'
    if (!['mp3', 'flac', 'm4a', 'aac'].includes(ext)) continue
    const actualTier = TIER_FOR_TONE[tone] ?? 'standard'
    const fellBack = quality !== actualTier && !(quality === 'hires' && actualTier === 'lossless')
    return {
      url: streamUrl.toString(),
      expiresAt: Date.now() + 20 * 60_000,
      format: ext,
      bitrate: BITRATE_FOR_TONE[tone] ?? null,
      size: null,
      quality: actualTier,
      level: actualTier,
      ...(fellBack ? { actualQuality: actualTier, fallbackFrom: quality } : {}),
      gain: 0,
      peak: 0,
      freeTrial: false,
      headers: { Referer: 'https://www.migu.cn/', 'User-Agent': 'Mozilla/5.0' },
    }
  }
  throw new MusicProviderError(502, 'source_unavailable', 'Migu official strategy returned no playable stream')
}
