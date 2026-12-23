/**
 * The native Netease provider. Methods are thin: build an endpoint call, insist on a successful
 * envelope, hand the payload to `normalize.ts`. Pagination and composition (artist detail, radio
 * detail, home) live here because they span more than one endpoint.
 */
import type { MusicAccount, MusicFmMode, MusicSearchType, MusicTrack } from '../../../../shared/music/model'
import { musicTrackKey } from '../../../../shared/music/model'
import type {
  MusicAccountStatus,
  MusicAlbumDetail,
  MusicAlbumSummary,
  MusicArtistDetail,
  MusicArtistEventPage,
  MusicArtistSummary,
  MusicHome,
  MusicLyricPayload,
  MusicMvDetail,
  MusicMvSummary,
  MusicPage,
  MusicPlaylistDetail,
  MusicPlaylistSummary,
  MusicRadioDetail,
  MusicRadioSummary,
  MusicSearchResult,
  MusicToplistSummary,
  MusicUserProfile,
} from '../../../../shared/music/api'
import type { MusicCommentPage, MusicCommentPost } from '../../../../shared/music/comments'
import {
  MusicProviderError,
  type MusicAlbumQuery,
  type MusicArtistQuery,
  type MusicCommentLike,
  type MusicCommentQuery,
  type MusicCursorPage,
  type MusicHeartModeQuery,
  type MusicHotSearch,
  type MusicLoginSession,
  type MusicMvQuery,
  type MusicMvSource,
  type MusicPageQuery,
  type MusicPlaylistCategory,
  type MusicPlaylistQuery,
  type MusicProvider,
  type MusicQrChallenge,
  type MusicQrPollResult,
  type MusicRadioCategory,
  type MusicRadioListQuery,
  type MusicStreamSource,
  type MusicSuggestionResult,
} from '../types'
import { neteaseEndpoints, type NeteaseCall } from './endpoints'
import {
  normalizeAccount,
  normalizeAlbumDetail,
  normalizeAlbumSummary,
  normalizeArtistDetail,
  normalizeArtistEvents,
  normalizeArtistSummary,
  normalizeCommentPage,
  normalizeDefaultKeyword,
  normalizeHotSearchItems,
  normalizeLyric,
  normalizeMvDetail,
  normalizeMvSource,
  normalizeMvSummary,
  normalizePlaylistCategories,
  normalizePlaylistDetail,
  normalizePlaylistSummary,
  normalizeProgram,
  normalizeRadioCategories,
  normalizeRadioDetail,
  normalizeRadioSummary,
  normalizeSearch,
  normalizeSearchSuggestions,
  normalizeStreamSource,
  normalizeToplistSummary,
  normalizeTrack,
} from './normalize'
import { cookieJarToString, cookiePairs, parseCookie, requestNetease, type NeteaseResponse } from './request'
import { NeteaseLogin, type NeteaseLoginRequest, type NeteaseLoginTransport } from './login'
import { ExternalNeteaseProvider } from './external'
import { logger } from '../../../lib/logger'

export interface NeteaseProviderOptions {
  cookie?: string
  timeoutMs?: number
  retries?: number
  beforeRequest?: () => void
}

function playlistTrackIds(body: unknown): string[] {
  const playlist = (body as { playlist?: { trackIds?: unknown } } | null)?.playlist
  const ids = Array.isArray(playlist?.trackIds) ? playlist.trackIds : []
  return ids.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const id = (item as { id?: unknown }).id
    return typeof id === 'string' || typeof id === 'number' ? [String(id)] : []
  })
}

const SEARCH_TYPES: Record<MusicSearchType, number> = {
  song: 1,
  lyric: 1006,
  album: 10,
  playlist: 1000,
  mv: 1004,
  radio: 1009,
  artist: 100,
  user: 1002,
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function text(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function number(value: unknown, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function messageOf(body: Record<string, unknown>, fallback: string): string {
  return text(body.msg) || text(body.message) || fallback
}

export class NeteaseProvider implements MusicProvider, NeteaseLoginTransport {
  readonly id = 'netease' as const
  private readonly cookies = new Map<string, string>()
  private readonly timeoutMs: number
  private readonly retries: number
  private readonly beforeRequest?: () => void
  private readonly login: NeteaseLogin

  constructor(options: NeteaseProviderOptions = {}) {
    for (const [name, value] of Object.entries(parseCookie(options.cookie))) {
      this.cookies.set(name, value)
    }
    this.timeoutMs = options.timeoutMs ?? 8_000
    this.retries = options.retries ?? 1
    this.beforeRequest = options.beforeRequest
    this.login = new NeteaseLogin(this)
  }

  currentCookie(): string {
    return cookieJarToString(Object.fromEntries(this.cookies))
  }

  private hasSession(): boolean {
    return this.cookies.has('MUSIC_U')
  }

  absorbCookie(cookie: string | string[]): void {
    for (const [name, value] of cookiePairs(cookie)) this.cookies.set(name, value)
  }

  resetCookie(): void {
    this.cookies.clear()
  }

  private async exchange(call: NeteaseCall): Promise<NeteaseResponse> {
    this.beforeRequest?.()
    const response = await requestNetease(call.path, call.crypto, call.body, {
      cookie: this.currentCookie(),
      timeoutMs: this.timeoutMs,
      retries: this.retries,
      method: call.method,
    })
    if (response.cookie.length > 0) this.absorbCookie(response.cookie)
    return response
  }

  private errorFor(response: NeteaseResponse, code: number): MusicProviderError {
    const message = messageOf(response.body, `Netease answered ${code}`)
    if (response.error) return new MusicProviderError(502, 'network_error', response.error, response.body)
    if (code === 301 || code === -462) {
      return new MusicProviderError(401, 'auth_required', message, response.body)
    }
    if (code === 404) return new MusicProviderError(404, 'not_found', message, response.body)
    if (code >= 500 || response.status >= 500) {
      return new MusicProviderError(502, 'upstream_error', message, response.body)
    }
    return new MusicProviderError(400, 'upstream_error', message, response.body)
  }

  private async bodyOf(
    call: NeteaseCall,
    allowed: readonly number[] = [200],
  ): Promise<Record<string, unknown>> {
    const response = await this.exchange(call)
    const code = number(response.body.code, response.status)
    if (response.error) throw this.errorFor(response, code)
    if (!response.ok || !allowed.includes(code)) throw this.errorFor(response, code)
    return response.body
  }

  async request(input: NeteaseLoginRequest): Promise<Record<string, unknown>> {
    if (input.kind === 'qr-key') return this.bodyOf(neteaseEndpoints.loginQrKey())
    if (input.kind === 'qr-check') {
      return this.bodyOf(neteaseEndpoints.loginQrCheck(input.key), [800, 801, 802, 803])
    }
    return this.bodyOf(neteaseEndpoints.logout(), [200, 301])
  }

  async readAccount(): Promise<MusicAccount | null> {
    const response = await this.exchange(neteaseEndpoints.userAccount())
    const code = number(response.body.code, response.status)
    if (response.error) throw this.errorFor(response, code)
    if (code === 301) return null
    if (!response.ok || code >= 400) throw this.errorFor(response, code)
    return normalizeAccount(response.body)
  }

  async search(query: Parameters<MusicProvider['search']>[0]): Promise<MusicSearchResult> {
    const body = await this.bodyOf(
      neteaseEndpoints.search({
        keywords: query.keywords,
        type: SEARCH_TYPES[query.type],
        limit: query.limit,
        offset: query.offset,
      }),
    )
    return normalizeSearch(body, query.type, query.limit, query.offset)
  }

  async searchHot(): Promise<MusicHotSearch> {
    const [defaults, hot] = await Promise.all([
      this.bodyOf(neteaseEndpoints.searchDefault()),
      this.bodyOf(neteaseEndpoints.searchHot()),
    ])
    return {
      defaultKeyword: normalizeDefaultKeyword(defaults),
      items: normalizeHotSearchItems(hot),
    }
  }

  async suggest(keywords: string): Promise<MusicSuggestionResult> {
    const body = await this.bodyOf(neteaseEndpoints.searchSuggest(keywords))
    return { items: normalizeSearchSuggestions(body) }
  }

  async home(): Promise<MusicHome> {
    const daily = this.hasSession()
      ? this.dailyTracks().catch((error: unknown) => {
          if (!(error instanceof MusicProviderError) || error.code !== 'auth_required') throw error
          logger.warn('music/providers/netease/client', '[music] daily recommendations need a fresh Netease login:', error.message)
          return []
        })
      : Promise.resolve<MusicTrack[]>([])
    const [playlists, songs, artists, albums, dailyTracks] = await Promise.all([
      this.bodyOf(neteaseEndpoints.personalizedPlaylists(12)),
      this.bodyOf(neteaseEndpoints.personalizedNewSongs(12)),
      this.bodyOf(neteaseEndpoints.topArtists({ limit: 12, offset: 0 })),
      this.bodyOf(neteaseEndpoints.albumNewest()),
      daily,
    ])
    return {
      dailyTracks,
      fmEnabled: this.hasSession(),
      recommendedPlaylists: list(record(playlists).result).map(normalizePlaylistSummary),
      hotArtists: list(record(artists).artists).map(normalizeArtistSummary),
      newAlbums: list(record(albums).albums).map(normalizeAlbumSummary),
      newTracks: list(record(songs).result).map((item) => normalizeTrack(item)),
    }
  }

  async dailyTracks(): Promise<MusicTrack[]> {
    const body = await this.bodyOf(neteaseEndpoints.recommendSongs())
    return list(record(body.data).dailySongs).map((item) => normalizeTrack(item))
  }

  async personalFm(mode: MusicFmMode): Promise<MusicTrack[]> {
    const body = await this.bodyOf(neteaseEndpoints.personalFm(mode))
    return list(body.data).map((item) => normalizeTrack(item))
  }

  async fmTrash(providerId: string): Promise<void> {
    await this.bodyOf(neteaseEndpoints.fmTrash(providerId))
  }

  async comments(query: MusicCommentQuery): Promise<MusicCommentPage> {
    const body = await this.bodyOf(neteaseEndpoints.comments(query))
    return normalizeCommentPage(body, query.offset)
  }

  async likeComment(input: MusicCommentLike): Promise<void> {
    await this.bodyOf(neteaseEndpoints.commentLike(input))
  }

  async postComment(input: MusicCommentPost): Promise<void> {
    await this.bodyOf(neteaseEndpoints.commentPost(input))
  }

  async heartMode(query: MusicHeartModeQuery): Promise<MusicTrack[]> {
    const body = await this.bodyOf(neteaseEndpoints.heartMode(query))
    return list(body.data)
      .map((item) => record(item).songInfo)
      .filter((item): item is unknown => Boolean(item))
      .map((item) => normalizeTrack(item))
  }

  async likedPlaylistId(): Promise<string> {
    const account = await this.readAccount()
    if (!account) return ''
    const body = await this.bodyOf(neteaseEndpoints.likedPlaylist(account.accountId))
    const playlist = list(body.playlist)
      .map((item) => record(item))
      .find((item) => Number(item.specialType) === 5)
    return playlist ? text(playlist.id) : ''
  }

  async songDetail(providerIds: string[]): Promise<MusicTrack[]> {
    if (providerIds.length === 0) return []
    const body = await this.bodyOf(neteaseEndpoints.songDetail(providerIds))
    return list(body.songs).map((item) => normalizeTrack(item))
  }

  async playlists(query: MusicPlaylistQuery): Promise<MusicCursorPage<MusicPlaylistSummary>> {
    if (query.kind === 'recommended') {
      const body = await this.bodyOf(neteaseEndpoints.personalizedPlaylists(query.limit))
      const items = list(record(body).result).map(normalizePlaylistSummary)
      return { items, total: items.length, hasMore: false, cursor: 0 }
    }
    const body =
      query.kind === 'highquality'
        ? await this.bodyOf(
            neteaseEndpoints.highqualityPlaylists({
              category: query.category,
              before: query.before,
              limit: query.limit,
              offset: query.offset,
            }),
          )
        : await this.bodyOf(
            neteaseEndpoints.topPlaylists({
              category: query.category,
              order: query.order,
              limit: query.limit,
              offset: query.offset,
            }),
          )
    const items = list(body.playlists).map(normalizePlaylistSummary)
    const total = number(body.total, items.length)
    return {
      items,
      total,
      hasMore: body.more === true || query.offset + items.length < total,
      cursor: number(body.lasttime, 0),
    }
  }

  async playlistCategories(): Promise<MusicPlaylistCategory[]> {
    return normalizePlaylistCategories(await this.bodyOf(neteaseEndpoints.playlistCategories()))
  }

  async playlist(providerId: string, page: MusicPageQuery): Promise<MusicPlaylistDetail> {
    // The detail endpoint carries the whole track-id list but only returns the first `n` full
    // snapshots. Ask for none, slice the ids for this page and fetch exactly those songs; a 100k
    // request would make every playlist page pay for the entire catalogue payload.
    let body = await this.bodyOf(neteaseEndpoints.playlistDetail(providerId, 0))
    let detail = normalizePlaylistDetail(body)
    let ids = playlistTrackIds(body)
    if (ids.length === 0) {
      const fallback = Math.min(5_000, page.offset + page.limit)
      body = await this.bodyOf(neteaseEndpoints.playlistDetail(providerId, fallback))
      detail = normalizePlaylistDetail(body)
      ids = playlistTrackIds(body)
    }
    if (ids.length > 0) {
      const pageIds = ids.slice(page.offset, page.offset + page.limit)
      const found = await this.songDetail(pageIds)
      const byId = new Map(found.map((track) => [track.providerId, track]))
      const tracks = pageIds.flatMap((id) => {
        const track = byId.get(id)
        return track ? [track] : []
      })
      const total = Math.max(detail.total, ids.length)
      return {
        playlist: detail.playlist,
        tracks,
        total,
        hasMore: page.offset + tracks.length < total,
      }
    }
    const tracks = detail.tracks.slice(page.offset, page.offset + page.limit)
    return {
      playlist: detail.playlist,
      tracks,
      total: detail.total,
      hasMore: page.offset + tracks.length < detail.total,
    }
  }

  async albums(query: MusicAlbumQuery): Promise<MusicPage<MusicAlbumSummary>> {
    const body =
      query.kind === 'newest'
        ? await this.bodyOf(neteaseEndpoints.albumNewest())
        : await this.bodyOf(
            neteaseEndpoints.albumNew({
              area: query.area,
              limit: query.limit,
              offset: query.offset,
            }),
          )
    const items = list(body.albums).map(normalizeAlbumSummary)
    const total = number(body.total, items.length)
    return { items, total, hasMore: body.more === true || query.offset + items.length < total }
  }

  async album(providerId: string): Promise<MusicAlbumDetail> {
    return normalizeAlbumDetail(await this.bodyOf(neteaseEndpoints.album(providerId)))
  }

  async artist(query: MusicArtistQuery): Promise<MusicArtistDetail> {
    const [detail, songs, albums] = await Promise.all([
      this.bodyOf(neteaseEndpoints.artistDetail(query.id)),
      this.bodyOf(
        neteaseEndpoints.artistSongs({
          id: query.id,
          order: 'hot',
          limit: query.songLimit,
          offset: 0,
        }),
      ),
      this.bodyOf(
        neteaseEndpoints.artistAlbums(query.id, {
          limit: query.albumLimit,
          offset: query.albumOffset,
        }),
      ),
    ])
    return normalizeArtistDetail(detail, songs, albums, number(record(albums).total, 0))
  }

  async artistSongs(providerId: string, order: 'hot' | 'time', page: MusicPageQuery): Promise<MusicTrack[]> {
    const body = await this.bodyOf(
      neteaseEndpoints.artistSongs({ id: providerId, order, limit: page.limit, offset: page.offset }),
    )
    return list(body.songs).map((item) => normalizeTrack(item))
  }

  async artistFollow(providerId: string, follow: boolean): Promise<void> {
    await this.bodyOf(neteaseEndpoints.artistFollow(providerId, follow))
  }

  async artistEvents(providerId: string, before: number | null, limit: number): Promise<MusicArtistEventPage> {
    if (!providerId) return { items: [], before: null }
    const profile = await this.bodyOf(neteaseEndpoints.artistDetail(providerId))
    const data = record(profile.data)
    const artist = Object.keys(record(data.artist)).length ? record(data.artist) : record(profile.artist)
    const uid = text(artist.accountId) || text(artist.accountID)
    if (!uid) return { items: [], before: null }
    const body = await this.bodyOf(neteaseEndpoints.artistEvents({ uid, before, limit }))
    return normalizeArtistEvents(body)
  }

  async artistsTop(page: MusicPageQuery): Promise<MusicPage<MusicArtistSummary>> {
    const body = await this.bodyOf(neteaseEndpoints.topArtists(page))
    const items = list(body.artists).map(normalizeArtistSummary)
    const total = number(body.total, page.offset + items.length)
    return { items, total, hasMore: body.more === true || page.offset + items.length < total }
  }

  async toplists(): Promise<MusicToplistSummary[]> {
    const body = await this.bodyOf(neteaseEndpoints.toplist())
    return list(body.list).map(normalizeToplistSummary)
  }

  async mvList(query: MusicMvQuery): Promise<MusicPage<MusicMvSummary>> {
    const body = await this.bodyOf(
      neteaseEndpoints.mvAll({
        area: query.area,
        type: query.type,
        order: query.order,
        limit: query.limit,
        offset: query.offset,
      }),
    )
    const items = list(body.data).map(normalizeMvSummary)
    const total = number(body.count, items.length)
    return { items, total, hasMore: body.hasMore === true || query.offset + items.length < total }
  }

  async mvDetail(providerId: string): Promise<MusicMvDetail> {
    return normalizeMvDetail(await this.bodyOf(neteaseEndpoints.mvDetail(providerId)))
  }

  async mvUrl(providerId: string): Promise<MusicMvSource> {
    const source = normalizeMvSource(await this.bodyOf(neteaseEndpoints.mvUrl(providerId)))
    if (!source) throw new MusicProviderError(502, 'source_unavailable', 'Netease returned no MV URL')
    return source
  }

  async radioCategories(): Promise<MusicRadioCategory[]> {
    return normalizeRadioCategories(await this.bodyOf(neteaseEndpoints.djCategories()))
  }

  async radioRecommend(): Promise<MusicRadioSummary[]> {
    const body = await this.bodyOf(neteaseEndpoints.djRecommend())
    return list(body.djRadios).map(normalizeRadioSummary)
  }

  async radioToday(): Promise<MusicTrack[]> {
    const body = await this.bodyOf(neteaseEndpoints.djTodayPreferred())
    return list(body.data).map(normalizeProgram)
  }

  async radioHot(query: MusicRadioListQuery): Promise<MusicPage<MusicRadioSummary>> {
    const body = await this.bodyOf(
      neteaseEndpoints.djRadioHot({
        categoryId: query.categoryId ?? '',
        limit: query.limit,
        offset: query.offset,
      }),
    )
    const items = list(body.djRadios).map(normalizeRadioSummary)
    const total = number(body.count, items.length)
    return { items, total, hasMore: query.offset + items.length < total }
  }

  async radioSubscriptions(page: MusicPageQuery): Promise<MusicPage<MusicRadioSummary>> {
    const body = await this.bodyOf(neteaseEndpoints.djSublist(page))
    const items = list(body.djRadios).map(normalizeRadioSummary)
    const total = number(body.count, items.length)
    return { items, total, hasMore: page.offset + items.length < total }
  }

  async radio(providerId: string, page: MusicPageQuery): Promise<MusicRadioDetail> {
    const [detail, programs] = await Promise.all([
      this.bodyOf(neteaseEndpoints.djDetail(providerId)),
      this.bodyOf(
        neteaseEndpoints.djPrograms({
          radioId: providerId,
          limit: page.limit,
          offset: page.offset,
        }),
      ),
    ])
    return normalizeRadioDetail(detail, programs, page.offset)
  }

  async radioSubscribe(providerId: string, subscribe: boolean): Promise<void> {
    await this.bodyOf(neteaseEndpoints.djSubscribe(providerId, subscribe))
  }

  async lyrics(providerId: string): Promise<MusicLyricPayload> {
    const body = await this.bodyOf(neteaseEndpoints.lyric(providerId))
    return normalizeLyric(body, musicTrackKey('netease', providerId))
  }

  async stream(providerId: string, quality: string): Promise<MusicStreamSource> {
    const body = await this.bodyOf(
      neteaseEndpoints.songUrl({
        ids: [providerId],
        level: quality,
        encodeType: 'flac',
      }),
    )
    const source = normalizeStreamSource(body, quality)
    if (!source) {
      throw new MusicProviderError(
        502,
        'source_unavailable',
        'Netease returned no playable URL for this track and quality',
        body,
      )
    }
    return source
  }

  async downloadUrl(providerId: string, quality: string): Promise<MusicStreamSource> {
    const body = await this.bodyOf(
      neteaseEndpoints.songDownloadUrl({
        ids: [providerId],
        level: quality,
        encodeType: 'flac',
      }),
    )
    const source = normalizeStreamSource(body, quality)
    if (!source) {
      throw new MusicProviderError(
        502,
        'source_unavailable',
        'Netease returned no download URL for this track and quality',
        body,
      )
    }
    return source
  }

  async accountStatus(): Promise<MusicAccountStatus> {
    return this.login.status()
  }

  async userProfile(uid: string): Promise<MusicUserProfile> {
    const [detail, playlists] = await Promise.all([
      this.bodyOf(neteaseEndpoints.userDetail(uid)),
      this.bodyOf(neteaseEndpoints.userPlaylists(uid, 100, 0)),
    ])
    const profile = record(detail.profile)
    const rows = list(playlists.playlist)
      .map((item) => normalizePlaylistSummary(item))
      .filter((item) => item.id)
    return {
      id: text(profile.userId) || uid,
      nickname: text(profile.nickname) || 'Netease user',
      avatarUrl: text(profile.avatarUrl),
      signature: text(profile.signature),
      follows: number(profile.follows, 0),
      followers: number(profile.followeds, 0),
      playlists: rows,
    }
  }

  async loginQrKey(): Promise<MusicQrChallenge> {
    return this.login.createQr()
  }

  async loginQrPoll(key: string): Promise<MusicQrPollResult> {
    return this.login.pollQr(key)
  }

  async loginCookie(cookie: string): Promise<MusicLoginSession> {
    return this.login.connectCookie(cookie)
  }

  async logout(): Promise<void> {
    await this.login.logout()
  }
}

export interface CreateNeteaseProviderOptions extends NeteaseProviderOptions {
  /** When set, reads go through the self-hosted NCM API instead of the native client. */
  upstreamBaseUrl?: string
}

export function createNeteaseProvider(options: CreateNeteaseProviderOptions = {}): MusicProvider {
  if (options.upstreamBaseUrl) {
    return new ExternalNeteaseProvider({
      baseUrl: options.upstreamBaseUrl,
      cookie: options.cookie,
      timeoutMs: options.timeoutMs,
      retries: options.retries,
      beforeRequest: options.beforeRequest,
    })
  }
  return new NeteaseProvider(options)
}
