/**
 * Official Migu lyrics resolved through resourceinfo `lrcUrl`.
 */
import type { MusicLyricPayload } from '../../../../shared/music/api'
import { providerFetch, providerJson, readBoundedBytes } from '../http'
import { MusicProviderError } from '../types'
import { parseMiguProviderId, type MiguResourceItem } from './normalize'

const MIGU_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'

export const MIGU_COMMON_HEADERS = {
  Referer: 'https://m.music.migu.cn/',
  ua: 'Android_migu',
  version: '5.0.1',
}

export async function fetchMiguResourceInfo(copyrightId: string): Promise<MiguResourceItem | null> {
  if (!/^\d+$/.test(copyrightId)) return null
  const body = await providerJson<{ code?: string; resource?: MiguResourceItem[] }>(
    `https://c.musicapp.migu.cn/MIGUM2.0/v1.0/content/resourceinfo.do?resourceType=2&copyrightId=${encodeURIComponent(copyrightId)}`,
    {
      headers: { ...MIGU_COMMON_HEADERS },
      userAgent: MIGU_UA,
      timeoutMs: 10_000,
    },
  )
  if (body.code !== '000000') return null
  return body.resource?.find((item) => String(item.copyrightId) === copyrightId) ?? body.resource?.[0] ?? null
}

export async function fetchMiguLyrics(providerId: string): Promise<MusicLyricPayload> {
  const { copyrightId } = parseMiguProviderId(providerId)
  const resource = await fetchMiguResourceInfo(copyrightId)
  const url = resource?.lrcUrl?.trim() ?? ''
  if (!url || !/^https?:\/\//i.test(url)) {
    return { lyric: null, hasTranslation: false, hasWordByWord: false }
  }
  let text: string
  try {
    const response = await providerFetch(url.replace(/^http:\/\//i, 'https://'), {
      headers: { Referer: 'https://h5.nf.migu.cn/' },
      userAgent: MIGU_UA,
      timeoutMs: 10_000,
    })
    text = new TextDecoder('utf-8').decode(await readBoundedBytes(response, 2 * 1024 * 1024))
  } catch (error) {
    if (error instanceof MusicProviderError) return { lyric: null, hasTranslation: false, hasWordByWord: false }
    throw error
  }
  const clean = text.replace(/^\uFEFF/, '').trim()
  if (!clean || !/\[\d{1,3}:\d{1,2}/.test(clean) || /^\s*</.test(clean)) {
    return { lyric: null, hasTranslation: false, hasWordByWord: false }
  }
  return {
    lyric: {
      trackKey: `migu:${providerId}`,
      source: 'migu',
      lrc: clean,
      tlyric: '',
      yrc: '',
      fetchedAt: Date.now(),
    },
    hasTranslation: false,
    hasWordByWord: false,
  }
}
