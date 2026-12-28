/**
 * Builds a full MusicProvider from the subset a content source actually implements.
 *
 * Unsupported methods reject with a typed provider error; the capability table keeps UI and discovery
 * routes from calling them in normal operation.
 */
import { MusicProviderError, type MusicProvider } from './types'
import { MUSIC_PROVIDER_ID_MAX, type MusicArtist, type MusicProviderId, type MusicProviderMeta, type MusicTrack, type MusicSearchType } from '../../../shared/music/model'
import type { MusicSearchResult } from '../../../shared/music/api'

export function sourceTrack(
  provider: MusicProviderId,
  input: Partial<MusicTrack> & { providerId: string; title: string },
): MusicTrack {
  return {
    id: input.id ?? `${provider}:${input.providerId}`.slice(0, MUSIC_PROVIDER_ID_MAX * 2),
    provider,
    providerId: input.providerId,
    kind: input.kind ?? 'song',
    title: input.title,
    artists: input.artists ?? [],
    album: input.album ?? '',
    albumId: input.albumId ?? '',
    coverUrl: input.coverUrl ?? '',
    coverKey: '',
    durationMs: input.durationMs ?? 0,
    format: input.format ?? '',
    bitrate: input.bitrate ?? null,
    size: input.size ?? null,
    sha256: '',
    r2Key: null,
    source: input.source ?? provider,
    sourceQuality: input.sourceQuality ?? '',
    ...(input.fee === undefined ? {} : { fee: input.fee }),
    ...(input.providerMeta ? { providerMeta: input.providerMeta } : {}),
    gainDb: 0,
    peak: 0,
    createdAt: 0,
    updatedAt: 0,
  }
}

export function searchResult(type: MusicSearchType, tracks: MusicTrack[] = [], total = tracks.length, hasMore = false): MusicSearchResult {
  return {
    type,
    tracks,
    artists: [],
    albums: [],
    playlists: [],
    users: [],
    mvs: [],
    radios: [],
    total,
    hasMore,
  }
}

export function artistNames(value: string): MusicArtist[] {
  return value
    .split(/[\u3001,/&]/)
    .map((name) => name.trim())
    .filter(Boolean)
    .map((name) => ({ id: '', name }))
}

export function partialMeta(meta: MusicProviderMeta): MusicProviderMeta | undefined {
  return Object.keys(meta).length ? meta : undefined
}

export function unsupportedProvider(id: MusicProviderId, methods: Partial<MusicProvider>): MusicProvider {
  const target = { id, ...methods } as MusicProvider
  return new Proxy(target, {
    get(object, property, receiver) {
      if (property === "then" || property === "catch" || property === "finally") return undefined
      if (Reflect.has(object, property)) return Reflect.get(object, property, receiver)
      if (property === 'currentCookie') return () => ''
      if (property === 'accountStatus') return async () => ({ account: null })
      return async () => {
        throw new MusicProviderError(409, 'unsupported', `${id} does not support ${String(property)}`)
      }
    },
  })
}