/** Public scrobbling contracts shared by the music client and Worker routes. */
export type MusicScrobbleProvider = 'lastfm' | 'listenbrainz'
export type MusicScrobbleProviderSetting = MusicScrobbleProvider | 'off'
export type MusicScrobbleKind = 'now-playing' | 'scrobble'
export type MusicScrobbleStatus = 'pending' | 'sent' | 'failed' | 'auth_failed'

export interface MusicScrobbleAccount {
  provider: MusicScrobbleProvider
  enabled: boolean
  updatedAt: number
}

export interface MusicScrobblePayload {
  title: string
  artists: string[]
  album: string
}

export interface MusicScrobbleEvent {
  eventId: string
  trackId: string
  provider: MusicScrobbleProvider
  kind: MusicScrobbleKind
  playedAt: number
  durationMs: number
  payload: MusicScrobblePayload
  status: MusicScrobbleStatus
  attempts: number
  nextRetryAt: number | null
  lastError: string
  createdAt: number
  updatedAt: number
}

export interface MusicScrobbleEventInput {
  trackId: string
  eventId: string
  kind: MusicScrobbleKind
  playedAt: number
  durationMs: number
}

export interface MusicScrobbleLibrary {
  account: MusicScrobbleAccount | null
  events: MusicScrobbleEvent[]
}

export interface MusicLastfmAuthorization {
  token: string
  authorizationUrl: string
}

export type MusicScrobbleAccountInput =
  | { provider: 'off' }
  | { provider: MusicScrobbleProvider; token: string }
