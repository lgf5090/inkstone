/**
 * Capability matrix and deployment switches for music content sources.
 *
 * UI and routes read this table instead of assuming every source supports Netease's full surface.
 */
import type { Env } from '../../env'
import { MUSIC_ONLINE_SOURCE_IDS, type OnlineMusicProviderId } from '../../../shared/music/model'

export type MusicSourceId = OnlineMusicProviderId

export interface MusicProviderCapabilities {
  search: boolean
  suggest: boolean
  home: boolean
  playlists: boolean
  albums: boolean
  artists: boolean
  comments: boolean
  mv: boolean
  radio: boolean
  login: boolean
  /** The source accepts a pasted account cookie stored encrypted per user. */
  cookieAuth: boolean
  lyrics: boolean
  stream: boolean
  sourceQuality: boolean
}

const FULL_CAPS: MusicProviderCapabilities = {
  search: true,
  suggest: true,
  home: true,
  playlists: true,
  albums: true,
  artists: true,
  comments: true,
  mv: true,
  radio: true,
  login: true,
  cookieAuth: true,
  lyrics: true,
  stream: true,
  sourceQuality: true,
}

const SOURCE_CAPS: Record<MusicSourceId, MusicProviderCapabilities> = {
  netease: FULL_CAPS,
  qq: {
    search: true,
    suggest: true,
    home: false,
    playlists: false,
    albums: false,
    artists: false,
    comments: false,
    mv: false,
    radio: false,
    login: false,
    cookieAuth: true,
    lyrics: true,
    stream: true,
    sourceQuality: true,
  },
  kugou: {
    search: true,
    suggest: true,
    home: false,
    playlists: false,
    albums: false,
    artists: false,
    comments: false,
    mv: false,
    radio: false,
    login: false,
    cookieAuth: true,
    lyrics: true,
    stream: true,
    sourceQuality: true,
  },
  kuwo: {
    search: true,
    suggest: true,
    home: false,
    playlists: false,
    albums: false,
    artists: false,
    comments: false,
    mv: false,
    radio: false,
    login: false,
    cookieAuth: false,
    lyrics: true,
    stream: true,
    sourceQuality: true,
  },
  migu: {
    search: true,
    suggest: true,
    home: false,
    playlists: false,
    albums: false,
    artists: false,
    comments: false,
    mv: false,
    radio: false,
    login: false,
    cookieAuth: false,
    lyrics: true,
    stream: true,
    sourceQuality: true,
  },
  bilibili: {
    search: true,
    suggest: false,
    home: false,
    playlists: false,
    albums: false,
    artists: false,
    comments: false,
    mv: false,
    radio: false,
    login: false,
    cookieAuth: true,
    lyrics: false,
    stream: true,
    sourceQuality: false,
  },
  subsonic: {
    search: true,
    suggest: false,
    home: false,
    playlists: false,
    albums: false,
    artists: false,
    comments: false,
    mv: false,
    radio: false,
    login: false,
    cookieAuth: false,
    lyrics: true,
    stream: true,
    sourceQuality: false,
  },
}

export const MUSIC_SOURCE_IDS: readonly MusicSourceId[] = MUSIC_ONLINE_SOURCE_IDS

export function isMusicSourceId(value: string): value is MusicSourceId {
  return (MUSIC_SOURCE_IDS as readonly string[]).includes(value)
}

function enabledFlag(value: string | undefined): boolean {
  return value === '1' || value?.toLowerCase() === 'true'
}

export function musicSourceEnabled(env: Env, source: MusicSourceId): boolean {
  if (source === 'netease') return true
  if (source === 'qq') return enabledFlag(env.MUSIC_ENABLE_QQ)
  if (source === 'kugou') return enabledFlag(env.MUSIC_ENABLE_KUGOU)
  if (source === 'kuwo') return env.MUSIC_ENABLE_KUWO !== '0'
  if (source === 'migu') return env.MUSIC_ENABLE_MIGU !== '0'
  if (source === 'bilibili') return enabledFlag(env.MUSIC_ENABLE_BILIBILI)
  return env.MUSIC_ENABLE_SUBSONIC !== '0'
}

export function musicSourceCapabilities(source: MusicSourceId): MusicProviderCapabilities {
  return SOURCE_CAPS[source]
}

export function musicSourceSupports(source: MusicSourceId, capability: keyof MusicProviderCapabilities): boolean {
  return SOURCE_CAPS[source][capability]
}