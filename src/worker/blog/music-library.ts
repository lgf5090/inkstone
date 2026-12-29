import type { MusicArtist } from '@shared/music/model'
import type {
  BlogMusicConfig,
  BlogMusicLibraryStatus,
  BlogMusicLibrarySummary,
  BlogMusicTrack,
  BlogSitePublic,
} from '@shared/blog/model'
import type { Env } from '../env'

/**
 * The blog's read-only view of the owner's music library.
 *
 * Only tracks this account actually stored in R2 are publishable: a provider snapshot without bytes
 * would make the public page ask the music provider for a stream, which is neither the blog's data
 * nor a stable public source. Playlists are owner-scoped by their query, and a playlist id from
 * another account resolves to an empty list instead of a different owner's rows.
 *
 * Audio and covers never expose an R2 key. Each listed track gets a short-lived HMAC token bound to
 * the owner, the object kind, the track id and the current public scope version; the public audio/cover
 * routes verify the token AND re-check live scope membership, non-soft-deleted state and enabled library
 * integration before reading the bucket. Tokens refresh whenever `/api/blog/site` is rebuilt.
 *
 * External proxy contract (`/_blog/*`):
 * The external blog Worker maps `/_blog/music/audio/<id>?t=...` to `<origin>/api/blog/music/audio/<id>?t=...`
 * and `/_blog/music/cover/<id>?t=...` to `<origin>/api/blog/music/cover/<id>?t=...` with header
 * `x-blog-proxy-key: $BLOG_PROXY_KEY`. The proxy must forward `Range`/`If-None-Match` request headers and
 * `206`/`Content-Range`/`416`/`304` responses unmodified, keep `t` query intact, never cache responses
 * carrying `t` in a shared cache (responses already carry `private`), and rate-limit per visitor IP.
 */

const MEDIA_TOKEN_TTL_MS = 2 * 60 * 60 * 1000
const MAX_AUDIO_TOKEN_LENGTH = 512
const MAX_TRACKS = 200
const MAX_PLAYLIST_TRACKS = 500
/** A fixed local-development secret: the proxy guard already lets dev run without BLOG_PROXY_KEY. */
const DEV_MEDIA_SECRET = 'inkstone-blog-media-dev-secret-0001'

interface MediaTokenPayload {
  k: 'audio' | 'cover'
  u: string
  i: string
  e: number
  v?: string
}

export interface BlogMusicPublicScope {
  active: boolean
  scope: 'all' | 'playlist'
  playlistId: string | null
  version: string
}

/**
 * Canonical public library scope descriptor embedded into the signed token payload as `v`.
 * Changing provider, libraryScope or libraryPlaylistId changes the version and invalidates tokens.
 */
export function blogMusicPublicScope(raw: unknown): BlogMusicPublicScope {
  const record = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const provider = typeof record.provider === 'string' ? record.provider : 'none'
  const scope = record.libraryScope === 'playlist' ? 'playlist' : 'all'
  const playlistId = scope === 'playlist' && typeof record.libraryPlaylistId === 'string' && record.libraryPlaylistId.trim()
    ? record.libraryPlaylistId.trim().slice(0, 120)
    : null
  return {
    active: provider === 'library',
    scope,
    playlistId,
    version: JSON.stringify([provider, scope, playlistId ?? '']),
  }
}

/** Real-time scope check so playlist removal revokes tokens before their 2-hour TTL without a DB write. */
export async function isTrackInBlogMusicScope(
  db: D1Database,
  userId: string,
  trackId: string,
  scope: BlogMusicPublicScope,
): Promise<boolean> {
  if (!scope.active) return false
  if (scope.scope === 'playlist') {
    if (!scope.playlistId) return false
    const row = await db.prepare(
      `SELECT 1 AS ok
         FROM music_playlist_item i
         JOIN music_playlist p ON p.user_id = i.user_id AND p.id = i.playlist_id
         JOIN music_track t ON t.user_id = i.user_id AND t.id = i.track_id
        WHERE i.user_id = ?1 AND i.playlist_id = ?2 AND i.track_id = ?3
          AND t.deleted_at IS NULL AND t.r2_key IS NOT NULL AND t.r2_key <> ''
        LIMIT 1`,
    ).bind(userId, scope.playlistId, trackId).first<{ ok: number }>()
    return Boolean(row)
  }
  const row = await db.prepare(
    `SELECT 1 AS ok FROM music_track
      WHERE user_id = ?1 AND id = ?2
        AND deleted_at IS NULL AND r2_key IS NOT NULL AND r2_key <> ''
      LIMIT 1`,
  ).bind(userId, trackId).first<{ ok: number }>()
  return Boolean(row)
}

function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(value: string): Uint8Array | null {
  try {
    const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4)
    const binary = atob(padded)
    return Uint8Array.from(binary, (char) => char.charCodeAt(0))
  } catch {
    return null
  }
}

function mediaSecret(env: Env): string | null {
  const unlock = typeof env.BLOG_UNLOCK_SECRET === 'string' ? env.BLOG_UNLOCK_SECRET : ''
  if (unlock) return unlock
  const proxy = typeof env.BLOG_PROXY_KEY === 'string' ? env.BLOG_PROXY_KEY : ''
  if (proxy) return proxy
  // Production compiles `DEV` to false and therefore fails closed; local development may omit both
  // secrets, the same way `requireBlogProxy` permits it, so the library is still playable there.
  return import.meta.env?.DEV === true ? DEV_MEDIA_SECRET : null
}

/**
 * Whether this deployment can sign a music link.
 *
 * `requireBlogProxy` accepts any non-empty proxy key, so the signer must accept the same key: a length
 * check here once rejected a real deployment's short key and silently dropped every R2 track while the
 * admin still counted them as playable.
 */
export function blogMediaSigningReady(env: Env): boolean {
  return mediaSecret(env) !== null
}

async function mediaKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
}

async function signWithKey(key: CryptoKey, payload: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload)))
}

async function sign(secret: string, payload: string): Promise<Uint8Array> {
  return signWithKey(await mediaKey(secret), payload)
}

function equal(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let index = 0; index < a.length; index++) diff |= a.charCodeAt(index) ^ b.charCodeAt(index)
  return diff === 0
}

export async function issueBlogMediaToken(
  env: Env,
  kind: MediaTokenPayload['k'],
  userId: string,
  trackId: string,
  now = Date.now(),
  scopeVersion?: string,
): Promise<string | null> {
  const secret = mediaSecret(env)
  if (!secret) return null
  const payload = base64Url(new TextEncoder().encode(JSON.stringify({
    k: kind, u: userId, i: trackId, e: now + MEDIA_TOKEN_TTL_MS, ...(scopeVersion ? { v: scopeVersion } : {}),
  })))
  return `${payload}.${base64Url(await sign(secret, payload))}`
}

async function issueBlogMediaTokens(
  env: Env,
  kind: MediaTokenPayload['k'],
  userId: string,
  trackIds: readonly string[],
  scopeVersion: string,
  now = Date.now(),
): Promise<Map<string, string>> {
  const secret = mediaSecret(env)
  if (!secret) return new Map()
  const key = await mediaKey(secret)
  const tokens = new Map<string, string>()
  for (const trackId of trackIds) {
    const payload = base64Url(new TextEncoder().encode(JSON.stringify({
      k: kind, u: userId, i: trackId, e: now + MEDIA_TOKEN_TTL_MS, v: scopeVersion,
    })))
    tokens.set(trackId, `${payload}.${base64Url(await signWithKey(key, payload))}`)
  }
  return tokens
}

export async function verifyBlogMediaToken(
  env: Env,
  kind: MediaTokenPayload['k'],
  userId: string,
  trackId: string,
  token: string | null | undefined,
  now = Date.now(),
  expectedScopeVersion?: string,
): Promise<boolean> {
  const secret = mediaSecret(env)
  if (!secret || !token || token.length > MAX_AUDIO_TOKEN_LENGTH) return false
  const [payload, signature, extra] = token.split('.')
  if (!payload || !signature || extra) return false
  if (!equal(signature, base64Url(await sign(secret, payload)))) return false
  const bytes = fromBase64Url(payload)
  if (!bytes) return false
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<MediaTokenPayload>
    return parsed.k === kind && parsed.u === userId && parsed.i === trackId
      && typeof parsed.e === 'number' && Number.isFinite(parsed.e) && parsed.e > now
      && (expectedScopeVersion === undefined || parsed.v === expectedScopeVersion)
  } catch {
    return false
  }
}

function parseArtists(raw: string): MusicArtist[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return []
      const name = typeof (entry as { name?: unknown }).name === 'string' ? (entry as { name: string }).name.trim() : ''
      return name ? [{ id: typeof (entry as { id?: unknown }).id === 'string' ? (entry as { id: string }).id : '', name }] : []
    })
  } catch {
    return []
  }
}

interface PlayableTrackRow {
  id: string
  title: string
  artists: string
  duration_ms: number
  cover_url: string
  cover_key: string
  r2_key: string
  updated_at: number
}

const PLAYABLE_COLUMNS = 'id, title, artists, duration_ms, cover_url, cover_key, r2_key, updated_at'

export async function listBlogMusicLibrary(
  db: D1Database,
  userId: string,
  mediaSigningReady = true,
): Promise<BlogMusicLibrarySummary> {
  const [totalTracks, playableTracks, otherOwner, other, playlists] = await Promise.all([
    db.prepare(
      `SELECT COUNT(*) AS n FROM music_track WHERE user_id = ?1 AND deleted_at IS NULL`,
    ).bind(userId).first<{ n: number }>(),
    db.prepare(
      `SELECT COUNT(*) AS n FROM music_track
       WHERE user_id = ?1 AND r2_key IS NOT NULL AND r2_key <> '' AND deleted_at IS NULL`,
    ).bind(userId).first<{ n: number }>(),
    db.prepare(
      `SELECT COUNT(*) AS n
         FROM music_playlist_item i
         JOIN music_playlist p ON p.user_id = i.user_id AND p.id = i.playlist_id
        WHERE i.user_id = ?1
          AND NOT EXISTS (
            SELECT 1 FROM music_track t WHERE t.user_id = i.user_id AND t.id = i.track_id
          )
          AND EXISTS (
            SELECT 1 FROM music_track o WHERE o.id = i.track_id AND o.user_id <> i.user_id
          )`,
    ).bind(userId).first<{ n: number }>(),
    db.prepare(
      `SELECT COUNT(*) AS n
         FROM music_playlist_item i
         JOIN music_playlist p ON p.user_id = i.user_id AND p.id = i.playlist_id
        WHERE i.user_id = ?1
          AND NOT EXISTS (
            SELECT 1 FROM music_track t WHERE t.user_id = i.user_id AND t.id = i.track_id
          )
          AND NOT EXISTS (
            SELECT 1 FROM music_track o WHERE o.id = i.track_id AND o.user_id <> i.user_id
          )`,
    ).bind(userId).first<{ n: number }>(),
    db.prepare(
      `SELECT p.id, p.name, p.description, p.cover_url,
              (p.cover_key IS NOT NULL AND p.cover_key <> '') AS has_cover,
              (SELECT COUNT(*) FROM music_playlist_item i
                WHERE i.user_id = p.user_id AND i.playlist_id = p.id) AS track_count,
              (SELECT COUNT(*) FROM music_playlist_item i
                JOIN music_track t ON t.user_id = i.user_id AND t.id = i.track_id
                WHERE i.user_id = p.user_id AND i.playlist_id = p.id
                  AND t.deleted_at IS NULL AND t.r2_key IS NOT NULL AND t.r2_key <> '') AS playable_count,
              p.updated_at
         FROM music_playlist p
        WHERE p.user_id = ?1
        ORDER BY (p.pinned_at IS NULL), p.pinned_at DESC, p.sort_order, p.created_at, p.id`,
    ).bind(userId).all<{
      id: string
      name: string
      description: string
      cover_url: string
      has_cover: number
      track_count: number
      playable_count: number
      updated_at: number
    }>(),
  ])
  const playable = playableTracks?.n ?? 0
  const total = totalTracks?.n ?? 0
  return {
    total: playable,
    totalTracks: total,
    playableTracks: playable,
    excluded: {
      noR2: total - playable,
      otherOwner: otherOwner?.n ?? 0,
      hidden: 0,
      other: other?.n ?? 0,
    },
    mediaSigningReady,
    ownerMismatch: false,
    playlists: playlists.results.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      coverUrl: row.cover_url,
      hasCover: row.has_cover === 1,
      trackCount: row.track_count,
      playableCount: row.playable_count,
      updatedAt: row.updated_at,
    })),
  }
}

/**
 * The library the admin picker may read.
 *
 * The public blog always reads the site owner's tracks. A signed-in owner of another account must not
 * see that account's library (the picker would also publish something they cannot preview), and must
 * not see their own library either, because it would never reach the blog. Answer with an explicit
 * mismatch instead of a misleading zero.
 */
export async function resolveBlogMusicLibrary(
  db: D1Database,
  viewerId: string,
  siteOwnerId: string | null,
  mediaSigningReady = true,
): Promise<BlogMusicLibrarySummary> {
  if (siteOwnerId && siteOwnerId !== viewerId) {
    return {
      total: 0,
      totalTracks: 0,
      playableTracks: 0,
      excluded: { noR2: 0, otherOwner: 0, hidden: 0, other: 0 },
      mediaSigningReady,
      ownerMismatch: true,
      playlists: [],
    }
  }
  return listBlogMusicLibrary(db, siteOwnerId ?? viewerId, mediaSigningReady)
}

async function playlistTracks(
  db: D1Database,
  userId: string,
  playlistId: string,
): Promise<PlayableTrackRow[]> {
  const playlist = await db.prepare(
    `SELECT id FROM music_playlist WHERE user_id = ?1 AND id = ?2`,
  ).bind(userId, playlistId).first<{ id: string }>()
  if (!playlist) return []
  const { results } = await db.prepare(
    `SELECT t.id, t.title, t.artists, t.duration_ms, t.cover_url, t.cover_key, t.r2_key, t.updated_at
       FROM music_playlist_item i
       JOIN music_track t ON t.user_id = i.user_id AND t.id = i.track_id
      WHERE i.user_id = ?1 AND i.playlist_id = ?2
        AND t.r2_key IS NOT NULL AND t.r2_key <> '' AND t.deleted_at IS NULL
      ORDER BY i.position, i.track_id
      LIMIT ${MAX_PLAYLIST_TRACKS}`,
  ).bind(userId, playlistId).all<PlayableTrackRow>()
  return results
}

async function allTracks(db: D1Database, userId: string): Promise<PlayableTrackRow[]> {
  const { results } = await db.prepare(
    `SELECT ${PLAYABLE_COLUMNS} FROM music_track
      WHERE user_id = ?1 AND r2_key IS NOT NULL AND r2_key <> '' AND deleted_at IS NULL
      ORDER BY updated_at DESC, id DESC
      LIMIT ${MAX_TRACKS}`,
  ).bind(userId).all<PlayableTrackRow>()
  return results
}

interface LibrarySelection {
  rows: PlayableTrackRow[]
  total: number
  playable: number
  status: Exclude<BlogMusicLibraryStatus, 'signing-unavailable'>
}

async function countTracks(db: D1Database, userId: string): Promise<{ total: number; playable: number }> {
  const [total, playable] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS n FROM music_track WHERE user_id = ?1 AND deleted_at IS NULL`).bind(userId).first<{ n: number }>(),
    db.prepare(
      `SELECT COUNT(*) AS n FROM music_track
       WHERE user_id = ?1 AND r2_key IS NOT NULL AND r2_key <> '' AND deleted_at IS NULL`,
    ).bind(userId).first<{ n: number }>(),
  ])
  return { total: total?.n ?? 0, playable: playable?.n ?? 0 }
}

async function countPlaylist(db: D1Database, userId: string, playlistId: string): Promise<{ total: number; playable: number }> {
  const [total, playable] = await Promise.all([
    db.prepare(
      `SELECT COUNT(*) AS n FROM music_playlist_item
       WHERE user_id = ?1 AND playlist_id = ?2`,
    ).bind(userId, playlistId).first<{ n: number }>(),
    db.prepare(
      `SELECT COUNT(*) AS n
         FROM music_playlist_item i
         JOIN music_track t ON t.user_id = i.user_id AND t.id = i.track_id
        WHERE i.user_id = ?1 AND i.playlist_id = ?2
          AND t.deleted_at IS NULL AND t.r2_key IS NOT NULL AND t.r2_key <> ''`,
    ).bind(userId, playlistId).first<{ n: number }>(),
  ])
  return { total: total?.n ?? 0, playable: playable?.n ?? 0 }
}

/**
 * Resolve the configured scope and say why it has no tracks.
 *
 * The counts come from the same predicates the public list uses, so the status cannot disagree with
 * the entries the admin card counted.
 */
async function selectLibraryTracks(
  db: D1Database,
  userId: string,
  music: BlogMusicConfig,
): Promise<LibrarySelection> {
  if (music.libraryScope === 'playlist') {
    if (!music.libraryPlaylistId) {
      return { rows: [], total: 0, playable: 0, status: 'playlist-missing' }
    }
    const playlist = await db.prepare(
      `SELECT id FROM music_playlist WHERE user_id = ?1 AND id = ?2`,
    ).bind(userId, music.libraryPlaylistId).first<{ id: string }>()
    if (!playlist) return { rows: [], total: 0, playable: 0, status: 'playlist-missing' }
    const counts = await countPlaylist(db, userId, music.libraryPlaylistId)
    if (counts.playable === 0) {
      return { rows: [], ...counts, status: 'playlist-empty' }
    }
    return {
      rows: await playlistTracks(db, userId, music.libraryPlaylistId),
      ...counts,
      status: 'ready',
    }
  }
  const counts = await countTracks(db, userId)
  if (counts.total === 0) return { rows: [], ...counts, status: 'empty' }
  if (counts.playable === 0) return { rows: [], ...counts, status: 'no-r2' }
  return { rows: await allTracks(db, userId), ...counts, status: 'ready' }
}

async function publicTracks(
  env: Env,
  userId: string,
  rows: readonly PlayableTrackRow[],
  scopeVersion: string,
): Promise<BlogMusicTrack[]> {
  const out: BlogMusicTrack[] = []
  const audioTokens = await issueBlogMediaTokens(env, 'audio', userId, rows.map((row) => row.id), scopeVersion)
  const coverTokens = await issueBlogMediaTokens(env, 'cover', userId, rows.filter((row) => row.cover_key).map((row) => row.id), scopeVersion)
  for (const row of rows) {
    const audioToken = audioTokens.get(row.id)
    if (!audioToken) continue
    const coverToken = row.cover_key ? coverTokens.get(row.id) ?? null : null
    const artist = parseArtists(row.artists).map((entry) => entry.name).join(', ')
    out.push({
      id: row.id,
      title: row.title,
      ...(artist ? { artist: artist.slice(0, 200) } : {}),
      source: `/_blog/music/audio/${encodeURIComponent(row.id)}?t=${encodeURIComponent(audioToken)}`,
      ...(coverToken
        ? { cover: `/_blog/music/cover/${encodeURIComponent(row.id)}?t=${encodeURIComponent(coverToken)}` }
        : row.cover_url && /^https?:\/\//i.test(row.cover_url)
          ? { cover: row.cover_url }
          : {}),
      ...(row.duration_ms > 0 ? { duration: Math.max(1, Math.round(row.duration_ms / 1000)) } : {}),
    })
  }
  return out
}

/** Replace the owner-library projection with real tracks and tokenised public addresses. */
export async function resolvePublicBlogMusic(
  env: Env,
  db: D1Database,
  userId: string,
  site: BlogSitePublic,
): Promise<BlogSitePublic> {
  const music = site.integrations.music
  if (music.provider !== 'library') return site
  const selection = await selectLibraryTracks(db, userId, music)
  const signingReady = blogMediaSigningReady(env)
  const tracks = signingReady
    ? await publicTracks(env, userId, selection.rows, blogMusicPublicScope(music).version)
    : []
  const status: BlogMusicLibraryStatus = selection.status === 'ready' && tracks.length === 0
    ? 'signing-unavailable'
    : selection.status
  return {
    ...site,
    integrations: {
      ...site.integrations,
      music: {
        ...music,
        enabled: tracks.length > 0,
        tracks,
        libraryStatus: status,
      },
    },
  }
}
