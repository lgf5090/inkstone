/**
 * QQ Music source backed by the public web endpoints.
 *
 * Search and lyrics use the public catalogue; playback asks for a vkey and falls back through the
 * standard, high and lossless filenames without attempting to bypass paid entitlements.
 */
import { providerJson, providerText } from '../http'
import { artistNames, partialMeta, searchResult, sourceTrack, unsupportedProvider } from '../adapter'
import type { MusicCursorPage, MusicPageQuery, MusicPlaylistCategory, MusicPlaylistQuery, MusicProvider, MusicStreamSource } from '../types'
import type { MusicPlaylistDetail, MusicPlaylistSummary, MusicSearchResult, MusicSearchSuggestion, MusicToplistSummary } from '../../../../shared/music/api'
import { decodeQrcContent } from '../../../../shared/music/lyric-decode'
import { sanitizeMusicProviderMeta } from '../../../../shared/music/provider-meta'
import type { MusicTrack } from '../../../../shared/music/model'
import { MusicProviderError } from '../types'

const QQ_HEADERS = { Referer: 'https://y.qq.com/', Origin: 'https://y.qq.com' }
const QQ_QUALITY_FILES: Record<string, string> = {
  standard: 'M500',
  higher: 'M500',
  exhigh: 'M800',
  lossless: 'F000',
  hires: 'F000',
  jyeffect: 'M800',
  sky: 'M800',
  jymaster: 'F000',
}

interface QqSong {
  songmid?: string
  songname?: string
  singername?: string
  albumname?: string
  albummid?: string
  interval?: number
  media_mid?: string
  pay?: { pay_play?: number; payplay?: number }
}

function normalizeQqSong(song: QqSong): MusicTrack | null {
  const providerId = song.songmid?.trim()
  if (!providerId) return null
  const pay = Number(song.pay?.pay_play ?? song.pay?.payplay ?? 0)
  const fee = pay === 1 ? 1 : pay === 0 ? 0 : undefined
  return sourceTrack('qq', {
    providerId,
    title: song.songname?.trim() || providerId,
    artists: artistNames(song.singername ?? ''),
    album: song.albumname?.trim() ?? '',
    albumId: song.albummid?.trim() ?? '',
    coverUrl: song.albummid ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${song.albummid}.jpg` : '',
    durationMs: Math.max(0, Number(song.interval ?? 0)) * 1000,
    format: 'mp3',
    ...(fee === undefined ? {} : { fee }),
    providerMeta: partialMeta(sanitizeMusicProviderMeta({
      mediaMid: song.media_mid || providerId,
      albumMid: song.albummid,
      pay,
      vip: pay === 1,
    }) ?? {}),
  })
}

export async function fetchQqSearch(type: string, keywords: string, limit: number, offset: number, headers: Record<string, string> = QQ_HEADERS): Promise<MusicSearchResult> {
  if (type !== 'song') return searchResult(type as MusicSearchResult['type'])
  const page = Math.floor(offset / Math.max(1, limit)) + 1
  const url = `https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=${encodeURIComponent(keywords)}&format=json&p=${page}&n=${Math.min(limit, 50)}&cr=1&new_json=1`
  const body = await providerJson<{ data?: { song?: { list?: QqSong[]; totalnum?: number } } }>(url, { headers })
  const list = body.data?.song?.list ?? []
  const tracks = list.flatMap((song) => {
    const track = normalizeQqSong(song)
    return track ? [track] : []
  })
  return searchResult('song', tracks, Number(body.data?.song?.totalnum ?? tracks.length))
}

function qqUinOf(headers: Record<string, string>): string {
  const cookie = headers.Cookie ?? ''
  const match = cookie.match(/(?:^|;\s*)(?:uin|p_uin)=([^;]+)/)
  const digits = match?.[1]?.replace(/^o/, '').replace(/\D/g, '') ?? ''
  return digits || '0'
}

async function qqStream(providerId: string, quality: string, headers: Record<string, string> = QQ_HEADERS, meta?: MusicTrack['providerMeta']): Promise<MusicStreamSource> {
  const requested = QQ_QUALITY_FILES[quality] ?? 'M500'
  const prefixLevel = quality === 'lossless' ? 'F000' : requested
  const levels = [...new Set([prefixLevel, 'M500'])]
  const uin = qqUinOf(headers)
  const mediaMid = (meta as { mediaMid?: string } | undefined)?.mediaMid || providerId
  for (const prefix of levels) {
    const extension = prefix === 'F000' ? 'flac' : 'mp3'
    const data = {
      req_0: {
        module: 'vkey.GetVkeyServer',
        method: 'CgiGetVkey',
        param: { guid: '10000', songmid: [providerId], songtype: [0], uin, loginflag: 1, platform: '20', filename: [`${prefix}${mediaMid}.${extension}`] },
      },
      comm: { uin: Number(uin) || 0, format: 'json', ct: 24, cv: 0 },
    }
    const url = `https://u.y.qq.com/cgi-bin/musicu.fcg?data=${encodeURIComponent(JSON.stringify(data))}`
    const body = await providerJson<{
      req_0?: { data?: { sip?: string[]; midurlinfo?: Array<{ purl?: string }> } }
    }>(url, { headers })
    const purl = body.req_0?.data?.midurlinfo?.[0]?.purl?.trim()
    if (!purl) continue
    const host = body.req_0?.data?.sip?.find((entry) => entry.startsWith('https://')) ?? body.req_0?.data?.sip?.[0] ?? 'https://ws.stream.qqmusic.qq.com/'
    const actual = prefix === 'F000' ? 'lossless' : prefix === 'M800' ? 'exhigh' : 'standard'
    const fellBack = quality === 'lossless' && actual !== 'lossless'
    return {
      url: `${host.replace(/\/?$/, '/')}${purl}`,
      expiresAt: Date.now() + 10 * 60_000,
      format: extension,
      bitrate: prefix === 'F000' ? 1411_000 : prefix === 'M800' ? 320_000 : 128_000,
      size: null,
      quality: actual,
      level: actual,
      ...(fellBack ? { actualQuality: actual, fallbackFrom: quality } : {}),
      gain: 0,
      peak: 0,
      freeTrial: false,
      headers: { Referer: 'https://y.qq.com/', 'User-Agent': 'Mozilla/5.0' },
    }
  }
  throw new MusicProviderError(502, 'source_unavailable', 'QQ Music returned no playable URL for this quality')
}

async function qqLyrics(providerId: string, headers: Record<string, string> = QQ_HEADERS) {
  const url = `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${encodeURIComponent(providerId)}&format=json&nobase64=1&g_tk=5381`
  const text = await providerText(url, { headers })
  let lyric = ''
  let trans = ''
  try {
    const body = JSON.parse(text) as { lyric?: string; trans?: string; qrc?: string }
    lyric = body.lyric ?? ''
    trans = body.trans ?? ''
    if (!lyric && body.qrc) lyric = decodeQrcContent(body.qrc) ?? ''
  } catch {
    lyric = ''
  }
  const decode = (value: string) => value.replace(/&#58;/g, ':').replace(/&#10;/g, '\n').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
  const lrc = decode(lyric)
  const tlyric = decode(trans)
  if (!lrc && !tlyric) return { lyric: null, hasTranslation: false, hasWordByWord: false }
  return {
    lyric: {
      trackKey: `qq:${providerId}`,
      source: 'qq',
      lrc,
      tlyric,
      yrc: '',
      fetchedAt: Date.now(),
    },
    hasTranslation: Boolean(tlyric),
    hasWordByWord: false,
  }
}

interface QqTopListItem {
  id?: number | string
  topTitle?: string
  picUrl?: string
  listenCount?: number
  songList?: Array<unknown>
}

async function qqToplists(headers: Record<string, string>): Promise<MusicToplistSummary[]> {
  const url = 'https://c.y.qq.com/v8/fcg-bin/fcg_myqq_toplist.fcg?g_tk=5381&uin=0&format=json&inCharset=utf-8&outCharset=utf-8&notice=0&platform=h5&needNewCode=1'
  const body = await providerJson<{ data?: { topList?: QqTopListItem[] } }>(url, { headers })
  return (body.data?.topList ?? []).flatMap((item) => {
    const id = String(item.id ?? '').trim()
    if (!id) return []
    return [{
      id,
      name: item.topTitle?.trim() || id,
      coverUrl: item.picUrl || '',
      description: '',
      trackCount: Array.isArray(item.songList) ? item.songList.length : 0,
    }]
  })
}

function mapToplistSong(entry: Record<string, unknown>): QqSong {
  const data = (entry.data && typeof entry.data === 'object' ? entry.data : entry) as Record<string, unknown>
  const singers = Array.isArray(data.singer)
    ? data.singer.map((s) => (s as { name?: string })?.name || '').filter(Boolean).join('/')
    : ''
  const albumObj = (data.album && typeof data.album === 'object' ? data.album : {}) as { name?: string; mid?: string }
  return {
    songmid: String(data.songmid ?? data.mid ?? ''),
    songname: String(data.songname ?? ''),
    singername: singers || (typeof data.singername === 'string' ? data.singername : ''),
    albumname: String(data.albumname ?? albumObj.name ?? ''),
    albummid: String(data.albummid ?? albumObj.mid ?? ''),
    interval: Number(data.interval ?? 0),
    media_mid: String(data.strMediaMid ?? data.media_mid ?? ''),
  }
}

async function qqToplist(providerId: string, page: MusicPageQuery, headers: Record<string, string>): Promise<MusicPlaylistDetail> {
  const offset = Math.max(0, Math.trunc(page.offset))
  const limit = Math.min(100, Math.max(1, Math.trunc(page.limit)))
  const url = `https://c.y.qq.com/v8/fcg-bin/fcg_v8_toplist_opt.fcg?page=detail&topid=${encodeURIComponent(providerId)}&offset=${offset}&limit=${limit}&format=json&g_tk=5381&inCharset=utf8&outCharset=utf-8&platform=yqq.json&needNewCode=0&uin=0`
  const body = await providerJson<{
    topinfo?: { ListName?: string; MacListPicUrl?: string; ListCount?: number }
    songlist?: Array<Record<string, unknown>>
    total?: number
  }>(url, { headers })
  const rawList = body.songlist ?? []
  const tracks = rawList.flatMap((entry) => {
    const track = normalizeQqSong(mapToplistSong(entry))
    return track ? [track] : []
  })
  const total = Number(body.total ?? body.topinfo?.ListCount ?? 0) || (offset + rawList.length < limit ? offset + rawList.length : 0) || tracks.length
  return {
    playlist: {
      id: providerId,
      provider: 'qq',
      providerId,
      name: body.topinfo?.ListName || `QQ Toplist ${providerId}`,
      description: '',
      coverUrl: body.topinfo?.MacListPicUrl || tracks[0]?.coverUrl || '',
      trackCount: total || offset + tracks.length,
    },
    tracks,
    total: total || offset + tracks.length,
    hasMore: total > 0 ? offset + rawList.length < total : rawList.length >= limit,
  }
}

const QQ_CATEGORY_CONF_URL = 'https://c.y.qq.com/splcloud/fcgi-bin/fcg_get_diss_tag_conf.fcg'
const QQ_DISS_BY_TAG_URL = 'https://c.y.qq.com/splcloud/fcgi-bin/fcg_get_diss_by_tag.fcg'
const QQ_MUSICU_URL = 'https://u.y.qq.com/cgi-bin/musicu.fcg'
const QQ_HOT_CATEGORY_ID = '10000000'
const QQ_HOT_GROUP_NAME = '\u70ed\u95e8'
const QQ_SORT_NEW = '2'
const QQ_SORT_HOT = '3'

interface QqCategoryEntry {
  id: string
  name: string
  hot: boolean
}

interface QqTagCategoryGroup {
  categoryGroupName?: string
  items?: Array<{ categoryId?: number | string; categoryName?: string }>
}

function httpsCover(url: string | undefined): string {
  return (url ?? '').trim().replace(/^http:\/\//i, 'https://')
}

async function fetchQqCategoryEntries(): Promise<QqCategoryEntry[]> {
  const url = new URL(QQ_CATEGORY_CONF_URL)
  const params: Record<string, string> = {
    picmid: '1', rnd: '1', g_tk: '5381', loginUin: '0', hostUin: '0', format: 'json',
    inCharset: 'utf8', outCharset: 'utf-8', notice: '0', platform: 'yqq.json', needNewCode: '0',
  }
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
  const body = await providerJson<{ code?: number; data?: { categories?: QqTagCategoryGroup[] } }>(url.toString(), {
    headers: QQ_HEADERS,
  })
  if (body.code !== 0) {
    throw new MusicProviderError(502, 'upstream_error', `QQ playlist categories failed (code ${body.code ?? 'unknown'})`)
  }
  const entries: QqCategoryEntry[] = []
  const seen = new Set<string>()
  for (const group of body.data?.categories ?? []) {
    const hot = group.categoryGroupName === QQ_HOT_GROUP_NAME
    for (const item of group.items ?? []) {
      const id = String(item.categoryId ?? '').trim()
      const name = item.categoryName?.trim() ?? ''
      // 10000000 is the aggregate shelf, which the UI already provides as its first "all" tab.
      if (!id || id === QQ_HOT_CATEGORY_ID || !name || seen.has(id)) continue
      seen.add(id)
      entries.push({ id, name, hot })
    }
  }
  return entries
}

async function resolveQqCategoryId(category: string | undefined): Promise<string> {
  const clean = (category ?? '').trim()
  if (!clean) return QQ_HOT_CATEGORY_ID
  if (/^\d+$/.test(clean)) return clean
  const entries = await fetchQqCategoryEntries()
  const found = entries.find((entry) => entry.name === clean)
  if (!found) throw new MusicProviderError(400, 'music_category_not_found', `Unknown QQ playlist category: ${clean}`)
  return found.id
}

async function fetchQqPlaylistSquare(
  query: MusicPlaylistQuery,
  headers: Record<string, string>,
): Promise<MusicCursorPage<MusicPlaylistSummary>> {
  const offset = Math.max(0, Math.trunc(query.offset))
  const limit = Math.min(50, Math.max(1, Math.trunc(query.limit)))
  const categoryId = await resolveQqCategoryId(query.category)
  const url = new URL(QQ_DISS_BY_TAG_URL)
  const params: Record<string, string> = {
    picmid: '1', rnd: '1', g_tk: '5381', loginUin: '0', hostUin: '0', format: 'json',
    inCharset: 'utf8', outCharset: 'utf-8', notice: '0', platform: 'yqq.json', needNewCode: '0',
    categoryId,
    sortId: query.order === 'new' ? QQ_SORT_NEW : QQ_SORT_HOT,
    sin: String(offset),
    ein: String(offset + limit - 1),
  }
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
  const body = await providerJson<{
    code?: number
    data?: {
      sum?: number
      list?: Array<{ dissid?: string | number; dissname?: string; imgurl?: string; creator?: { name?: string } }>
    }
  }>(url.toString(), { headers })
  if (body.code !== 0) {
    throw new MusicProviderError(502, 'upstream_error', `QQ playlist square failed (code ${body.code ?? 'unknown'})`)
  }
  const rawList = body.data?.list ?? []
  const items = rawList.flatMap((entry) => {
    const providerId = String(entry.dissid ?? '').trim()
    const name = entry.dissname?.trim() ?? ''
    if (!providerId || !name) return []
    return [{
      id: providerId,
      provider: 'qq' as const,
      providerId,
      name,
      description: '',
      coverUrl: httpsCover(entry.imgurl),
      trackCount: 0,
      ...(entry.creator?.name ? { creator: entry.creator.name } : {}),
    }]
  })
  const total = Number(body.data?.sum ?? 0) || offset + items.length
  return { items, total, hasMore: offset + rawList.length < total, cursor: offset + rawList.length }
}

function mapQqDissSong(entry: Record<string, unknown>): QqSong {
  const albumObj = (entry.album && typeof entry.album === 'object' ? entry.album : {}) as { name?: string; mid?: string }
  const fileObj = (entry.file && typeof entry.file === 'object' ? entry.file : {}) as { media_mid?: string }
  const payObj = (entry.pay && typeof entry.pay === 'object' ? entry.pay : {}) as { pay_play?: number; payplay?: number }
  const singers = Array.isArray(entry.singer)
    ? entry.singer.map((s) => (s as { name?: string })?.name || '').filter(Boolean).join('/')
    : ''
  return {
    songmid: String(entry.mid ?? entry.songmid ?? ''),
    songname: String(entry.name ?? entry.songname ?? ''),
    singername: singers || String(entry.singername ?? ''),
    albumname: String(entry.albumname ?? albumObj.name ?? ''),
    albummid: String(entry.albummid ?? albumObj.mid ?? ''),
    interval: Number(entry.interval ?? 0),
    media_mid: String(fileObj.media_mid ?? entry.media_mid ?? entry.strMediaMid ?? ''),
    pay: { pay_play: Number(payObj.pay_play ?? 0), payplay: Number(payObj.payplay ?? payObj.pay_play ?? 0) },
  }
}

interface QqDissDirInfo {
  title?: string
  desc?: string
  picurl?: string
  songnum?: number
  host_nick?: string
  creator?: { name?: string }
}

async function fetchQqPublicPlaylist(
  providerId: string,
  page: MusicPageQuery,
  headers: Record<string, string>,
): Promise<MusicPlaylistDetail> {
  if (!/^\d+$/.test(providerId)) {
    throw new MusicProviderError(400, 'music_playlist_invalid', 'QQ playlist id must be numeric')
  }
  const offset = Math.max(0, Math.trunc(page.offset))
  const limit = Math.min(100, Math.max(1, Math.trunc(page.limit)))
  const payload = {
    comm: { ct: 24, cv: 0 },
    req_1: {
      module: 'music.srfDissInfo.DissInfo',
      method: 'CgiGetDiss',
      param: {
        disstid: Number(providerId),
        dirid: 1,
        tag: false,
        song_begin: offset,
        song_num: limit,
        userinfo: false,
        orderlist: true,
        onlysonglist: 0,
      },
    },
  }
  const body = await providerJson<{
    req_1?: {
      code?: number
      data?: { dirinfo?: QqDissDirInfo; songlist?: Array<Record<string, unknown>>; totalnum?: number }
    }
  }>(QQ_MUSICU_URL, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const data = body.req_1?.data
  if (body.req_1?.code !== 0 || !data) {
    throw new MusicProviderError(502, 'upstream_error', `QQ playlist detail failed (code ${body.req_1?.code ?? 'unknown'})`)
  }
  const dir = data.dirinfo ?? {}
  const rawList = Array.isArray(data.songlist) ? data.songlist : []
  const tracks = rawList.flatMap((entry) => {
    const track = normalizeQqSong(mapQqDissSong(entry))
    return track ? [track] : []
  })
  const total = Number(dir.songnum ?? data.totalnum ?? 0) || offset + tracks.length
  return {
    playlist: {
      id: providerId,
      provider: 'qq',
      providerId,
      name: dir.title || providerId,
      description: dir.desc || '',
      coverUrl: httpsCover(dir.picurl) || tracks[0]?.coverUrl || '',
      trackCount: total,
      creator: dir.creator?.name || dir.host_nick || '',
    },
    tracks,
    total,
    hasMore: offset + rawList.length < total,
  }
}

export function createQqProvider(cookie?: string | null): MusicProvider {
  const headers = cookie ? { ...QQ_HEADERS, Cookie: cookie } : QQ_HEADERS
  const uinMatch = cookie?.match(/(?:^|;\s*)uin=([^;]+)/)
  return unsupportedProvider('qq', {
    accountStatus: async () => ({
      account: cookie
        ? {
            provider: 'qq',
            accountId: uinMatch?.[1]?.replace(/\D/g, '') || 'qq',
            nickname: 'QQ Music',
            avatarUrl: '',
            status: 'connected',
            updatedAt: Date.now(),
          }
        : null,
    }),
    currentCookie: () => cookie ?? '',
    search: async (query) => await fetchQqSearch(query.type, query.keywords, query.limit, query.offset, headers),
    suggest: async (keywords): Promise<{ items: MusicSearchSuggestion[] }> => {
      const result = await fetchQqSearch('song', keywords, 8, 0, headers)
      return {
        items: result.tracks.map((track) => ({
          kind: 'song' as const,
          id: track.providerId,
          name: track.title,
          detail: track.artists.map((artist) => artist.name).join(' / '),
        })),
      }
    },
    lyrics: async (providerId) => await qqLyrics(providerId, headers),
    playlists: async (query) => await fetchQqPlaylistSquare(query, headers),
    playlistCategories: async (): Promise<MusicPlaylistCategory[]> => (await fetchQqCategoryEntries()).map(({ name, hot }) => ({ name, hot })),
    playlist: async (providerId, page) => await fetchQqPublicPlaylist(providerId, page, headers),
    toplists: async () => await qqToplists(headers),
    toplist: async (providerId, page) => await qqToplist(providerId, page, headers),
    stream: async (providerId, quality, meta) => await qqStream(providerId, quality, headers, meta),
    downloadUrl: async (providerId, quality, meta) => await qqStream(providerId, quality, headers, meta),
    songDetail: async (providerIds) => {
      const tracks: MusicTrack[] = []
      for (const id of providerIds) {
        const result = await fetchQqSearch('song', id, 5, 0, headers)
        const found = result.tracks.find((track) => track.providerId === id)
        if (found) tracks.push(found)
      }
      return tracks
    },
  })
}