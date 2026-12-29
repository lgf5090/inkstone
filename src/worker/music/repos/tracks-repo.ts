/**
 * Track rows and the R2-aware delete and merge operations for the music library.
 *
 * Each function takes the owning `MusicStore` as its first argument; the facade methods in
 * `store.ts` delegate here so database access stays scoped to the store's `user_id`.
 */
import type { MusicStoreContract as MusicStore } from '../store-contract'
import type { MusicArtist, MusicProviderId, MusicSettings, MusicTrack } from '@shared/music/model'
import { musicTrackKey } from '@shared/music/model'
import type { MusicTrackInput, MusicTrackDeleteResult, TrackRow } from '../store-shared'
import { stringifyMusicProviderMeta } from '@shared/music/provider-meta'
import { MUSIC_LIMITS } from '@shared/music/constants'
import { idChunks } from '../../db/writes'
import { ApiError } from '../../lib/errors'
import { newId } from '../../lib/id'
import { normalizeMusicSettings } from '../settings'
import { logger } from '../../lib/logger'
import { TRACK_COLUMNS, TRACK_COLUMNS_T, parseArtists, parseStoredObject, toTrack } from '../store-shared'
import { buildTrackSearchIndex, type TrackSearchIndex } from '../pinyin-index'
import { deleteTrackLyricStatement, deleteTrackLyricsBatchStatement } from './lyrics-repo'

async function updateTrackSearchIndex(
  store: MusicStore,
  id: string,
  title: string,
  artists: readonly MusicArtist[],
  album: string,
): Promise<void> {
  const index = buildTrackSearchIndex(title, artists, album)
  await store.db.prepare(
    `UPDATE music_track SET search_pinyin = ?3, search_initials = ?4 WHERE user_id = ?1 AND id = ?2`,
  ).bind(store.userId, id, index.pinyin, index.initials).run()
}

function trackSearchIndexStatement(
  store: MusicStore,
  id: string,
  title: string,
  artists: readonly MusicArtist[],
  album: string,
): D1PreparedStatement {
  const index: TrackSearchIndex = buildTrackSearchIndex(title, artists, album)
  return store.db.prepare(
    `UPDATE music_track SET search_pinyin = ?3, search_initials = ?4 WHERE user_id = ?1 AND id = ?2`,
  ).bind(store.userId, id, index.pinyin, index.initials)
}

export async function backfillTrackSearchIndex(store: MusicStore, limit = 200): Promise<number> {
  const safeLimit = Math.min(500, Math.max(1, Math.trunc(limit)))
  const { results } = await store.db.prepare(
    `SELECT ${TRACK_COLUMNS} FROM music_track
      WHERE user_id = ?1 AND deleted_at IS NULL AND (search_pinyin = '' OR search_initials = '')
      ORDER BY updated_at ASC, id ASC LIMIT ?2`,
  ).bind(store.userId, safeLimit).all<TrackRow>()
  if (results.length === 0) return 0
  const statements = results.map((row) => {
    const artists = parseArtists(row.artists)
    return trackSearchIndexStatement(store, row.id, row.title, artists, row.album)
  })
  await store.db.batch(statements)
  return results.length
}

export async function getTrack(store: MusicStore, id: string, includeDeleted = false): Promise<MusicTrack | null> {
  const row = await store.trackRow(id, includeDeleted)
  return row ? toTrack(row) : null
}

export async function updateTrackMetadata(store: MusicStore, 
  id: string,
  patch: {
    title?: string
    artists?: MusicArtist[]
    album?: string
    coverUrl?: string
    albumArtist?: string
    discNo?: number | null
    trackNo?: number | null
    genre?: string
    year?: number | null
    composer?: string
    rating?: number | null
  },
): Promise<MusicTrack | null> {
  const current = await store.getTrack(id)
  if (!current) return null
  await store.db.prepare(
    `UPDATE music_track SET
       title = ?3, artists = ?4, album = ?5, cover_url = ?6, updated_at = ?7,
       album_artist = ?8, disc_no = ?9, track_no = ?10, genre = ?11, year = ?12,
       composer = ?13, rating = ?14
     WHERE user_id = ?1 AND id = ?2`,
  ).bind(
    store.userId,
    id,
    patch.title ?? current.title,
    JSON.stringify(patch.artists ?? current.artists),
    patch.album ?? current.album,
    patch.coverUrl ?? current.coverUrl,
    Date.now(),
    patch.albumArtist ?? current.albumArtist ?? '',
    patch.discNo === undefined ? current.discNo ?? null : patch.discNo,
    patch.trackNo === undefined ? current.trackNo ?? null : patch.trackNo,
    patch.genre ?? current.genre ?? '',
    patch.year === undefined ? current.year ?? null : patch.year,
    patch.composer ?? current.composer ?? '',
    patch.rating === undefined ? current.rating ?? null : patch.rating,
  ).run()
  await updateTrackSearchIndex(
    store,
    id,
    patch.title ?? current.title,
    patch.artists ?? current.artists,
    patch.album ?? current.album,
  )
  return store.getTrack(id)
}

/** Filename stem an import falls back to as its title (same rule as music-drive-shared trackTitle). */
function importedFilenameTitle(providerId: string): string {
  const colon = providerId.indexOf(':')
  const path = colon >= 0 ? providerId.slice(colon + 1) : providerId
  const filename = path.split(/[\\/]/).pop() || path
  const dot = filename.lastIndexOf('.')
  const stem = dot > 0 ? filename.slice(0, dot).trim() : ''
  return stem || filename
}

/**
 * Record an embedded-tag scan.
 *
 * With `onlyMissing` (every background auto-fill and explicit force rescan) this only fills fields
 * that are still empty: a user-edited non-fallback title, non-empty artists/album, a non-zero duration
 * and an existing cover_key are never replaced. Both success and failure stamp `metadata_scanned_at`
 * so a scanned row is never auto-scanned again; `metadata_scan_error` holds '' on success or a short
 * error code on failure, and only a manual `force` rescan re-runs it.
 */
export async function setTrackCover(
  store: MusicStore,
  id: string,
  coverKey: string,
  coverUrl: string,
): Promise<MusicTrack | null> {
  const result = await store.db.prepare(
    `UPDATE music_track SET cover_key = ?3, cover_url = ?4, updated_at = MAX(?5, updated_at + 1)
     WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`,
  ).bind(store.userId, id, coverKey, coverUrl, Date.now()).run()
  if (!result.meta.changes) return null
  return store.getTrack(id)
}

export async function attachEmbeddedMetadata(store: MusicStore,
  id: string,
  patch: {
    title: string
    artists: MusicArtist[]
    album: string
    durationMs: number
    bitrate: number | null
    coverKey: string
    gainDb?: number
    peak?: number
    loudnessSource?: 'replaygain' | 'r128'
    albumArtist?: string
    genre?: string
    year?: number | null
    discNo?: number | null
    trackNo?: number | null
    composer?: string
    rating?: number | null
    onlyMissing?: boolean
    scanError?: string
  },
): Promise<MusicTrack | null> {
  const current = await store.getTrack(id)
  if (!current) return null
  const now = Date.now()
  if (patch.scanError) {
    await store.db.prepare(
      `UPDATE music_track SET
         metadata_scanned_at = ?3, metadata_scan_error = ?4, updated_at = ?5
       WHERE user_id = ?1 AND id = ?2`,
    ).bind(store.userId, id, now, patch.scanError, now).run()
    return store.getTrack(id)
  }
  const onlyMissing = patch.onlyMissing === true
  const titleStillFallback = current.title.trim() === '' || current.title.trim() === importedFilenameTitle(current.providerId)
  const nextTitle = !onlyMissing || titleStillFallback
    ? (patch.title.trim() ? patch.title : current.title)
    : current.title
  const nextArtists = onlyMissing && current.artists.length > 0 ? current.artists : patch.artists
  const nextAlbum = onlyMissing && current.album.trim() !== '' ? current.album : (patch.album || current.album)
  const nextDuration = onlyMissing && current.durationMs > 0 ? current.durationMs : patch.durationMs
  const nextBitrate = onlyMissing && current.bitrate !== null ? current.bitrate : patch.bitrate
  const nextCoverKey = onlyMissing && current.coverKey !== '' ? current.coverKey : patch.coverKey
  const nextGenre = onlyMissing && (current.genre ?? '') !== '' ? current.genre : (patch.genre ?? current.genre ?? '')
  const nextYear = onlyMissing && current.year != null ? current.year : (patch.year === undefined ? current.year ?? null : patch.year)
  const nextDiscNo = onlyMissing && current.discNo != null ? current.discNo : (patch.discNo === undefined ? current.discNo ?? null : patch.discNo)
  const nextTrackNo = onlyMissing && current.trackNo != null ? current.trackNo : (patch.trackNo === undefined ? current.trackNo ?? null : patch.trackNo)
  const nextComposer = onlyMissing && (current.composer ?? '') !== '' ? current.composer : (patch.composer ?? current.composer ?? '')
  const nextRating = onlyMissing && current.rating != null ? current.rating : (patch.rating === undefined ? current.rating ?? null : patch.rating)
  await store.db.prepare(
    `UPDATE music_track SET
       title = ?3, artists = ?4, album = ?5, duration_ms = ?6, bitrate = ?7, cover_key = ?8,
       gain_db = ?9, peak = ?10, loudness_source = ?11, updated_at = ?12, album_artist = ?13,
       metadata_scanned_at = ?14, metadata_scan_error = ?15,
       genre = ?16, year = ?17, disc_no = ?18, track_no = ?19, composer = ?20, rating = ?21
     WHERE user_id = ?1 AND id = ?2`,
  ).bind(
    store.userId,
    id,
    nextTitle,
    JSON.stringify(nextArtists),
    nextAlbum,
    nextDuration,
    nextBitrate,
    nextCoverKey,
    patch.gainDb ?? current.gainDb ?? 0,
    patch.peak ?? current.peak ?? 0,
    patch.loudnessSource ?? current.loudnessSource ?? '',
    now,
    patch.albumArtist ?? current.albumArtist ?? '',
    now,
    '',
    nextGenre,
    nextYear,
    nextDiscNo,
    nextTrackNo,
    nextComposer,
    nextRating,
  ).run()
  await updateTrackSearchIndex(store, id, nextTitle, nextArtists, nextAlbum)
  return store.getTrack(id)
}

export async function listTracksByProvider(store: MusicStore, 
  provider: MusicProviderId,
  limit: number = MUSIC_LIMITS.trackListMax,
  offset = 0,
): Promise<MusicTrack[]> {
  const { results } = await store.db.prepare(
    `SELECT ${TRACK_COLUMNS} FROM music_track
      WHERE user_id = ?1 AND provider = ?2 AND deleted_at IS NULL
      ORDER BY updated_at DESC, id DESC LIMIT ?3 OFFSET ?4`,
  ).bind(store.userId, provider, Math.min(2_000, Math.max(1, Math.trunc(limit))), Math.max(0, Math.trunc(offset))).all<TrackRow>()
  return results.map(toTrack)
}

export async function countTracksByProvider(store: MusicStore, provider: MusicProviderId): Promise<number> {
  const row = await store.db.prepare(
    `SELECT COUNT(*) AS count FROM music_track WHERE user_id = ?1 AND provider = ?2 AND deleted_at IS NULL`,
  ).bind(store.userId, provider).first<{ count: number }>()
  return row?.count ?? 0
}

export async function listDownloadedTracks(store: MusicStore, 
  limit: number = MUSIC_LIMITS.trackListMax,
  offset = 0,
): Promise<MusicTrack[]> {
  const { results } = await store.db.prepare(
    `SELECT ${TRACK_COLUMNS} FROM music_track
      WHERE user_id = ?1 AND r2_key IS NOT NULL AND r2_key <> ''
        AND provider <> 'upload' AND deleted_at IS NULL
      ORDER BY updated_at DESC, id DESC LIMIT ?2 OFFSET ?3`,
  ).bind(store.userId, Math.min(2_000, Math.max(1, Math.trunc(limit))), Math.max(0, Math.trunc(offset))).all<TrackRow>()
  return results.map(toTrack)
}

export async function countDownloadedTracks(store: MusicStore): Promise<number> {
  const row = await store.db.prepare(
    `SELECT COUNT(*) AS count FROM music_track
      WHERE user_id = ?1 AND r2_key IS NOT NULL AND r2_key <> '' AND provider <> 'upload' AND deleted_at IS NULL`,
  ).bind(store.userId).first<{ count: number }>()
  return row?.count ?? 0
}

export async function getTracks(store: MusicStore, ids: readonly string[]): Promise<MusicTrack[]> {
  const unique = [...new Set(ids)].filter(Boolean)
  if (!unique.length) return []
  const found = new Map<string, MusicTrack>()
  for (const chunk of idChunks(unique)) {
    const marks = chunk.map((_, index) => `?${index + 2}`).join(', ')
    const { results } = await store.db.prepare(
      `SELECT ${TRACK_COLUMNS} FROM music_track WHERE user_id = ?1 AND id IN (${marks}) AND deleted_at IS NULL`,
    ).bind(store.userId, ...chunk).all<TrackRow>()
    for (const row of results) found.set(row.id, toTrack(row))
  }
  return unique.flatMap((id) => {
    const track = found.get(id)
    return track ? [track] : []
  })
}

export async function getPlaybackTrack(store: MusicStore, id: string, accountUserId = store.userId): Promise<{ track: MusicTrack; cookieCiphertext: string | null; settings: MusicSettings | null; sourceOverride: string | null } | null> {
  const row = await store.db.prepare(
    `SELECT ${TRACK_COLUMNS_T},
            (SELECT cookie_ciphertext FROM music_account
              WHERE user_id = ?3 AND provider = t.provider) AS account_cookie,
            (SELECT settings FROM music_setting WHERE user_id = ?3) AS settings_json,
            (SELECT source FROM music_source_override
              WHERE user_id = ?3 AND track_key = t.provider || ':' || t.provider_id) AS override_source
       FROM music_track t
      WHERE t.user_id = ?1
        AND (t.id = ?2 OR t.provider_id = ?2 OR (t.provider || ':' || t.provider_id) = ?2)
        AND t.deleted_at IS NULL
      ORDER BY CASE WHEN t.id = ?2 THEN 0 ELSE 1 END
      LIMIT 1`,
  ).bind(store.userId, id, accountUserId).first<TrackRow & { account_cookie: string | null; settings_json: string | null; override_source: string | null }>()
  if (!row) return null
  let settings: MusicSettings | null = null
  if (row.settings_json) {
    try {
      settings = normalizeMusicSettings(parseStoredObject<MusicSettings>(row.settings_json, 'music settings'))
    } catch (error) {
      logger.warn('music/store', '[inkstone] Music settings could not be read; using defaults:', error)
    }
  }
  return { track: toTrack(row), cookieCiphertext: row.account_cookie, settings, sourceOverride: row.override_source }
}

export async function findTrack(store: MusicStore, provider: MusicProviderId, providerId: string): Promise<MusicTrack | null> {
  const row = await store.trackRowByProvider(provider, providerId)
  return row ? toTrack(row) : null
}

/** Resolves a provider id without assuming a platform, so non-Netease tracks stay reachable. */
export async function findTrackByProviderId(store: MusicStore, providerId: string): Promise<MusicTrack | null> {
  const row = await store.db.prepare(
    `SELECT ${TRACK_COLUMNS} FROM music_track
      WHERE user_id = ?1 AND (provider_id = ?2 OR (provider || ':' || provider_id) = ?2) AND deleted_at IS NULL
      ORDER BY created_at DESC LIMIT 1`,
  ).bind(store.userId, providerId).first<TrackRow>()
  return row ? toTrack(row) : null
}

export async function upsertTrack(store: MusicStore, input: MusicTrackInput): Promise<MusicTrack> {
  const existing = await store.trackRowByProvider(input.provider, input.providerId, true)
  const now = Date.now()

  if (existing) {
    // A provider snapshot (`updatedAt: 0`) may be older than the row the reader edited. Pressing a
    // search result again must not roll that edit back; explicit metadata changes use
    // `updateTrackMetadata`, and backup restore plans existing identities without this call.
    if (input.updatedAt === 0) {
      const programId = existing.program_id || input.programId || ''
      const description = existing.description || input.description || ''
      if (programId !== existing.program_id || description !== existing.description) {
        await store.db.prepare(
          `UPDATE music_track SET program_id = ?3, description = ?4 WHERE user_id = ?1 AND id = ?2`,
        ).bind(store.userId, existing.id, programId, description).run()
        return (await store.getTrack(existing.id))!
      }
      return toTrack(existing)
    }
    const title = input.title
    const artists = input.artists ?? parseArtists(existing.artists)
    const album = input.album ?? existing.album
    const albumId = input.albumId ?? existing.album_id
    const coverUrl = input.coverUrl ?? existing.cover_url
    const coverKey = input.coverKey ?? existing.cover_key
    const durationMs = input.durationMs ?? existing.duration_ms
    const format = input.format ?? existing.format
    const bitrate = input.bitrate === undefined ? existing.bitrate : input.bitrate
    const size = input.size === undefined ? existing.size : input.size
    const sha256 = input.sha256 ?? existing.sha256
    const r2Key = input.r2Key === undefined ? existing.r2_key : input.r2Key
    const source = input.source ?? (existing.source || input.provider)
    const sourceQuality = input.sourceQuality ?? existing.source_quality
    const fee = input.fee === undefined ? existing.fee : input.fee
    const providerMeta = input.providerMeta === undefined
      ? existing.provider_meta
      : stringifyMusicProviderMeta(input.providerMeta)
    const gainDb = input.gainDb ?? existing.gain_db
    const peak = input.peak ?? existing.peak
    const loudnessSource = input.loudnessSource ?? (existing.loudness_source || undefined)
    const programId = input.programId ?? existing.program_id
    const description = input.description ?? existing.description
    const genre = input.genre === undefined ? (existing.genre ?? '') : input.genre
    const year = input.year === undefined ? existing.year ?? null : input.year
    const discNo = input.discNo === undefined ? existing.disc_no ?? null : input.discNo
    const trackNo = input.trackNo === undefined ? existing.track_no ?? null : input.trackNo
    const composer = input.composer === undefined ? (existing.composer ?? '') : input.composer
    const rating = input.rating === undefined ? existing.rating ?? null : input.rating
    await store.db.prepare(
      `UPDATE music_track SET
         kind = ?3, title = ?4, artists = ?5, album = ?6, album_id = ?7, cover_url = ?8,
         cover_key = ?9, duration_ms = ?10, format = ?11, bitrate = ?12, size = ?13,
         sha256 = ?14, r2_key = ?15, source = ?16, source_quality = ?17, gain_db = ?18,
         peak = ?19, loudness_source = ?20, program_id = ?21, description = ?22, updated_at = ?23,
         fee = ?24, provider_meta = ?25, album_artist = ?26, genre = ?27, year = ?28,
         disc_no = ?29, track_no = ?30, composer = ?31, rating = ?32, deleted_at = NULL
       WHERE user_id = ?1 AND id = ?2`,
    ).bind(
      store.userId,
      existing.id,
      input.kind ?? existing.kind,
      title,
      JSON.stringify(artists),
      album,
      albumId,
      coverUrl,
      coverKey,
      durationMs,
      format,
      bitrate,
      size,
      sha256,
      r2Key,
      source,
      sourceQuality,
      gainDb,
      peak,
      loudnessSource ?? '',
      programId,
      description,
      now,
      fee,
      providerMeta,
      input.albumArtist === undefined ? (existing.album_artist ?? '') : input.albumArtist,
      genre,
      year,
      discNo,
      trackNo,
      composer,
      rating,
    ).run()
    await updateTrackSearchIndex(store, existing.id, title, artists, album)
    return (await store.getTrack(existing.id))!
  }

  const id = input.id ?? newId()
  await store.db.prepare(
    `INSERT INTO music_track (${TRACK_COLUMNS})
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, NULL, '', ?30, ?31, ?32, ?33, ?34, ?35)`,
  ).bind(
    store.userId,
    id,
    input.provider,
    input.providerId,
    input.kind ?? 'song',
    input.title,
    JSON.stringify(input.artists ?? []),
    input.album ?? '',
    input.albumId ?? '',
    input.coverUrl ?? '',
    input.coverKey ?? '',
    input.durationMs ?? 0,
    input.format ?? '',
    input.bitrate ?? null,
    input.size ?? null,
    input.sha256 ?? '',
    input.r2Key ?? null,
    input.source ?? input.provider,
    input.sourceQuality ?? '',
    input.fee ?? null,
    stringifyMusicProviderMeta(input.providerMeta),
    input.gainDb ?? 0,
    input.peak ?? 0,
    input.loudnessSource ?? '',
    input.programId ?? '',
    input.description ?? '',
    now,
    now,
    input.albumArtist ?? '',
    input.genre ?? '',
    input.year ?? null,
    input.discNo ?? null,
    input.trackNo ?? null,
    input.composer ?? '',
    input.rating ?? null,
  ).run()
  await updateTrackSearchIndex(store, id, input.title, input.artists ?? [], input.album ?? '')
  const created = await store.getTrack(id)
  if (!created) throw new Error('music_track_insert_failed')
  return created
}

export async function upsertTracks(store: MusicStore, inputs: readonly MusicTrackInput[]): Promise<MusicTrack[]> {
  if (inputs.length === 0) return []
  const identities = JSON.stringify(inputs.map((input) => ({ provider: input.provider, providerId: input.providerId })))
  const { results } = await store.db.prepare(
    `SELECT ${TRACK_COLUMNS} FROM music_track
      WHERE user_id = ?1
        AND EXISTS (
          SELECT 1 FROM json_each(?2) AS identity
           WHERE json_extract(identity.value, '$.provider') = provider
             AND json_extract(identity.value, '$.providerId') = provider_id
        )`,
  ).bind(store.userId, identities).all<TrackRow>()
  const existing = new Map(results.map((row) => [`${row.provider}:${row.provider_id}`, row]))
  const created = new Map<string, string>()
  const statements: D1PreparedStatement[] = []
  const ids = inputs.map((input) => {
    const key = `${input.provider}:${input.providerId}`
    const row = existing.get(key)
    if (row) {
      if (input.updatedAt === 0) {
        const programId = row.program_id || input.programId || ''
        const description = row.description || input.description || ''
        const fee = row.fee ?? input.fee ?? null
        const providerMeta = row.provider_meta !== '{}' && row.provider_meta !== ''
          ? row.provider_meta
          : stringifyMusicProviderMeta(input.providerMeta)
        if (
          programId !== row.program_id || description !== row.description ||
          fee !== row.fee || providerMeta !== row.provider_meta
        ) {
          statements.push(store.db.prepare(
            `UPDATE music_track
                SET program_id = ?3, description = ?4, fee = ?5, provider_meta = ?6
              WHERE user_id = ?1 AND id = ?2`,
          ).bind(store.userId, row.id, programId, description, fee, providerMeta))
        }
        return row.id
      }
      const now = Date.now()
      statements.push(store.db.prepare(
        `UPDATE music_track SET
           kind = ?3, title = ?4, artists = ?5, album = ?6, album_id = ?7, cover_url = ?8,
           cover_key = ?9, duration_ms = ?10, format = ?11, bitrate = ?12, size = ?13,
           sha256 = ?14, r2_key = ?15, source = ?16, source_quality = ?17, gain_db = ?18,
           peak = ?19, loudness_source = ?20, program_id = ?21, description = ?22, updated_at = ?23,
           fee = ?24, provider_meta = ?25, album_artist = ?26, genre = ?27, year = ?28,
           disc_no = ?29, track_no = ?30, composer = ?31, rating = ?32
         WHERE user_id = ?1 AND id = ?2`,
      ).bind(
        store.userId,
        row.id,
        input.kind ?? row.kind,
        input.title,
        JSON.stringify(input.artists ?? parseArtists(row.artists)),
        input.album ?? row.album,
        input.albumId ?? row.album_id,
        input.coverUrl ?? row.cover_url,
        input.coverKey ?? row.cover_key,
        input.durationMs ?? row.duration_ms,
        input.format ?? row.format,
        input.bitrate === undefined ? row.bitrate : input.bitrate,
        input.size === undefined ? row.size : input.size,
        input.sha256 ?? row.sha256,
        input.r2Key === undefined ? row.r2_key : input.r2Key,
        input.source ?? (row.source || input.provider),
        input.sourceQuality ?? row.source_quality,
        input.gainDb ?? row.gain_db,
        input.peak ?? row.peak,
        input.loudnessSource ?? row.loudness_source,
        input.programId ?? row.program_id,
        input.description ?? row.description,
        now,
        input.fee === undefined ? row.fee : input.fee,
        input.providerMeta === undefined ? row.provider_meta : stringifyMusicProviderMeta(input.providerMeta),
        input.albumArtist === undefined ? (row.album_artist ?? '') : input.albumArtist,
        input.genre === undefined ? (row.genre ?? '') : input.genre,
        input.year === undefined ? row.year ?? null : input.year,
        input.discNo === undefined ? row.disc_no ?? null : input.discNo,
        input.trackNo === undefined ? row.track_no ?? null : input.trackNo,
        input.composer === undefined ? (row.composer ?? '') : input.composer,
        input.rating === undefined ? row.rating ?? null : input.rating,
      ))
      statements.push(trackSearchIndexStatement(
        store,
        row.id,
        input.title,
        input.artists ?? parseArtists(row.artists),
        input.album ?? row.album,
      ))
      return row.id
    }
    const prior = created.get(key)
    if (prior) return prior
    const id = input.id ?? newId()
    created.set(key, id)
    const now = Date.now()
    statements.push(store.db.prepare(
      `INSERT INTO music_track (${TRACK_COLUMNS})
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, NULL, '', ?30, ?31, ?32, ?33, ?34, ?35)`,
    ).bind(
      store.userId,
      id,
      input.provider,
      input.providerId,
      input.kind ?? 'song',
      input.title,
      JSON.stringify(input.artists ?? []),
      input.album ?? '',
      input.albumId ?? '',
      input.coverUrl ?? '',
      input.coverKey ?? '',
      input.durationMs ?? 0,
      input.format ?? '',
      input.bitrate ?? null,
      input.size ?? null,
      input.sha256 ?? '',
      input.r2Key ?? null,
      input.source ?? input.provider,
      input.sourceQuality ?? '',
      input.fee ?? null,
      stringifyMusicProviderMeta(input.providerMeta),
      input.gainDb ?? 0,
      input.peak ?? 0,
      input.loudnessSource ?? '',
      input.programId ?? '',
      input.description ?? '',
      now,
      now,
      input.albumArtist ?? '',
      input.genre ?? '',
      input.year ?? null,
      input.discNo ?? null,
      input.trackNo ?? null,
      input.composer ?? '',
      input.rating ?? null,
    ))
    statements.push(trackSearchIndexStatement(store, id, input.title, input.artists ?? [], input.album ?? ''))
    return id
  })
  if (statements.length > 0) await store.db.batch(statements)
  const saved = await store.getTracks(ids)
  const byId = new Map(saved.map((track) => [track.id, track]))
  return ids.flatMap((id) => {
    const track = byId.get(id)
    return track ? [track] : []
  })
}

export async function deleteTrack(store: MusicStore, id: string): Promise<MusicTrackDeleteResult> {
  const row = await store.trackRow(id)
  if (!row) return { deleted: false, queuedObjects: [] }

  const keys = new Set<string>()
  if (row.r2_key) keys.add(row.r2_key)
  if (row.cover_key) keys.add(row.cover_key)
  const ledger = await store.db.prepare(
    `SELECT r2_key FROM music_object WHERE user_id = ?1 AND track_id = ?2`,
  ).bind(store.userId, id).all<{ r2_key: string }>()
  for (const entry of ledger.results) keys.add(entry.r2_key)

  const keyList = [...keys].filter((key) => key.length > 0)
  const now = Date.now()
  const queued: string[] = []
  const statements: D1PreparedStatement[] = []

  if (keyList.length > 0) {
    // Shared objects (content-addressed covers in particular) stay while any track, playlist cover or
    // download still names them; the ledger row is only dropped once the last reference is gone.
    const keysJson = JSON.stringify(keyList)
    const { results: refs } = await store.db.prepare(
      `SELECT j.value AS key,
         (SELECT COUNT(*) FROM music_track
           WHERE user_id = ?1 AND r2_key = j.value AND id <> ?3) AS audio_refs,
         (SELECT COUNT(*) FROM music_track
           WHERE user_id = ?1 AND cover_key = j.value AND id <> ?3) AS cover_refs,
         (SELECT COUNT(*) FROM music_playlist
           WHERE user_id = ?1 AND cover_key = j.value) AS playlist_cover_refs,
         (SELECT COUNT(*) FROM music_upload
           WHERE user_id = ?1 AND cover_key = j.value) AS upload_cover_refs,
         (SELECT COUNT(*) FROM music_download
           WHERE user_id = ?1 AND r2_key = j.value
             AND status NOT IN ('queued', 'running', 'paused')) AS download_refs
       FROM json_each(?2) AS j`,
    ).bind(store.userId, keysJson, id).all<{
      key: string
      audio_refs: number
      cover_refs: number
      playlist_cover_refs: number
      upload_cover_refs: number
      download_refs: number
    }>()
    for (const ref of refs) {
      const total = (ref.audio_refs ?? 0) + (ref.cover_refs ?? 0)
        + (ref.playlist_cover_refs ?? 0) + (ref.upload_cover_refs ?? 0) + (ref.download_refs ?? 0)
      if (total > 0) continue
      queued.push(ref.key)
      statements.push(
        store.db.prepare(
          `INSERT OR IGNORE INTO music_cleanup (object_key, user_id, created_at) VALUES (?1, ?2, ?3)`,
        ).bind(ref.key, store.userId, now),
        store.db.prepare(`DELETE FROM music_object WHERE user_id = ?1 AND r2_key = ?2`).bind(store.userId, ref.key),
      )
    }
  }

  const trackKey = musicTrackKey(row.provider as MusicProviderId, row.provider_id)
  statements.push(
    store.db.prepare(`DELETE FROM music_playlist_item WHERE user_id = ?1 AND track_id = ?2`)
      .bind(store.userId, id),
    store.db.prepare(`DELETE FROM music_favorite WHERE user_id = ?1 AND track_id = ?2`)
      .bind(store.userId, id),
    store.db.prepare(`DELETE FROM music_history WHERE user_id = ?1 AND track_id = ?2`)
      .bind(store.userId, id),
    store.db.prepare(`DELETE FROM music_play_daily WHERE user_id = ?1 AND track_id = ?2`)
      .bind(store.userId, id),
    store.db.prepare(`DELETE FROM music_download
      WHERE user_id = ?1 AND track_id = ?2 AND status IN ('queued', 'running', 'paused')`)
      .bind(store.userId, id),
    deleteTrackLyricStatement(store.db, store.userId, id),
    store.db.prepare(`DELETE FROM music_lyric WHERE user_id = ?1 AND track_key = ?2`)
      .bind(store.userId, trackKey),
    store.db.prepare(`DELETE FROM music_lyric_ai WHERE user_id = ?1 AND track_key = ?2`)
      .bind(store.userId, trackKey),
    store.db.prepare(`DELETE FROM music_source_override WHERE user_id = ?1 AND track_key = ?2`)
      .bind(store.userId, trackKey),
    // A retained object no longer names this track as its owner; the key still leads every lookup.
    store.db.prepare(`UPDATE music_object SET track_id = NULL WHERE user_id = ?1 AND track_id = ?2`)
      .bind(store.userId, id),
    store.db.prepare(`DELETE FROM music_track WHERE user_id = ?1 AND id = ?2`).bind(store.userId, id),
  )

  await store.runStatements(statements)
  return { deleted: true, queuedObjects: queued }
}

export async function deleteTracks(store: MusicStore, ids: readonly string[]): Promise<{
  removed: string[]
  skipped: Array<{ id: string; reason: 'missing' }>
  queuedObjects: string[]
}> {
  const unique = [...new Set(ids.map((id) => id.trim()).filter(Boolean))]
  if (!unique.length) return { removed: [], skipped: [], queuedObjects: [] }

  const found: TrackRow[] = []
  for (const chunk of idChunks(unique)) {
    const marks = chunk.map((_, index) => `?${index + 2}`).join(', ')
    const { results } = await store.db.prepare(
      `SELECT ${TRACK_COLUMNS} FROM music_track WHERE user_id = ?1 AND id IN (${marks})`,
    ).bind(store.userId, ...chunk).all<TrackRow>()
    found.push(...results)
  }
  const foundIds = found.map((row) => row.id)
  const foundSet = new Set(foundIds)
  const skipped = unique.filter((id) => !foundSet.has(id)).map((id) => ({ id, reason: 'missing' as const }))
  if (!foundIds.length) return { removed: [], skipped, queuedObjects: [] }

  const idsJson = JSON.stringify(foundIds)
  const ledger = await store.db.prepare(
    `SELECT track_id, r2_key FROM music_object
      WHERE user_id = ?1 AND track_id IN (SELECT value FROM json_each(?2))`,
  ).bind(store.userId, idsJson).all<{ track_id: string; r2_key: string }>()
  const keys = new Set<string>()
  for (const row of found) if (row.r2_key) keys.add(row.r2_key)
  for (const row of ledger.results) if (row.r2_key) keys.add(row.r2_key)
  for (const row of found) if (row.cover_key) keys.add(row.cover_key)

  const queued: string[] = []
  if (keys.size > 0) {
    const keysJson = JSON.stringify([...keys])
    const { results: refs } = await store.db.prepare(
      `SELECT j.value AS key,
         (SELECT COUNT(*) FROM music_track
           WHERE user_id = ?1 AND r2_key = j.value
             AND id NOT IN (SELECT value FROM json_each(?3))) AS r2_refs,
         (SELECT COUNT(*) FROM music_track
           WHERE user_id = ?1 AND cover_key = j.value
             AND id NOT IN (SELECT value FROM json_each(?3))) AS cover_refs,
         (SELECT COUNT(*) FROM music_playlist
           WHERE user_id = ?1 AND cover_key = j.value) AS playlist_cover_refs,
         (SELECT COUNT(*) FROM music_upload
           WHERE user_id = ?1 AND cover_key = j.value) AS upload_cover_refs,
         (SELECT COUNT(*) FROM music_download
           WHERE user_id = ?1 AND r2_key = j.value
             AND status NOT IN ('queued', 'running', 'paused')) AS download_refs
       FROM json_each(?2) AS j`,
    ).bind(store.userId, keysJson, idsJson).all<{
      key: string
      r2_refs: number
      cover_refs: number
      playlist_cover_refs: number
      upload_cover_refs: number
      download_refs: number
    }>()
    for (const row of refs) {
      const total = (row.r2_refs ?? 0) + (row.cover_refs ?? 0)
        + (row.playlist_cover_refs ?? 0) + (row.upload_cover_refs ?? 0) + (row.download_refs ?? 0)
      if (total === 0) queued.push(row.key)
    }
  }

  const now = Date.now()
  const trackKeysJson = JSON.stringify(
    found.map((row) => musicTrackKey(row.provider as MusicProviderId, row.provider_id)),
  )
  const statements: D1PreparedStatement[] = []
  if (queued.length > 0) {
    const queuedJson = JSON.stringify(queued)
    statements.push(
      store.db.prepare(
        `INSERT OR IGNORE INTO music_cleanup (object_key, user_id, created_at)
         SELECT value, ?1, ?2 FROM json_each(?3)`,
      ).bind(store.userId, now, queuedJson),
      store.db.prepare(
        `DELETE FROM music_object WHERE user_id = ?1 AND r2_key IN (SELECT value FROM json_each(?2))`,
      ).bind(store.userId, queuedJson),
    )
  }
  statements.push(
    store.db.prepare(`DELETE FROM music_playlist_item
      WHERE user_id = ?1 AND track_id IN (SELECT value FROM json_each(?2))`).bind(store.userId, idsJson),
    store.db.prepare(`DELETE FROM music_favorite
      WHERE user_id = ?1 AND track_id IN (SELECT value FROM json_each(?2))`).bind(store.userId, idsJson),
    store.db.prepare(`DELETE FROM music_history
      WHERE user_id = ?1 AND track_id IN (SELECT value FROM json_each(?2))`).bind(store.userId, idsJson),
    store.db.prepare(`DELETE FROM music_play_daily
      WHERE user_id = ?1 AND track_id IN (SELECT value FROM json_each(?2))`).bind(store.userId, idsJson),
    store.db.prepare(`DELETE FROM music_download
      WHERE user_id = ?1 AND track_id IN (SELECT value FROM json_each(?2))
        AND status IN ('queued', 'running', 'paused')`).bind(store.userId, idsJson),
    deleteTrackLyricsBatchStatement(store.db, store.userId, idsJson),
    store.db.prepare(`DELETE FROM music_lyric
      WHERE user_id = ?1 AND track_key IN (SELECT value FROM json_each(?2))`).bind(store.userId, trackKeysJson),
    store.db.prepare(`DELETE FROM music_lyric_ai
      WHERE user_id = ?1 AND track_key IN (SELECT value FROM json_each(?2))`).bind(store.userId, trackKeysJson),
    store.db.prepare(`DELETE FROM music_source_override
      WHERE user_id = ?1 AND track_key IN (SELECT value FROM json_each(?2))`).bind(store.userId, trackKeysJson),
    store.db.prepare(`UPDATE music_object SET track_id = NULL
      WHERE user_id = ?1 AND track_id IN (SELECT value FROM json_each(?2))`).bind(store.userId, idsJson),
    store.db.prepare(`DELETE FROM music_track
      WHERE user_id = ?1 AND id IN (SELECT value FROM json_each(?2))`).bind(store.userId, idsJson),
  )
  await store.db.batch(statements)
  return { removed: foundIds, skipped, queuedObjects: queued }
}

export async function mergeTracks(store: MusicStore, keeperId: string, duplicateIds: readonly string[]): Promise<{ removed: string[]; queuedObjects: string[] }> {
  const duplicates = [...new Set(duplicateIds.filter((id) => id && id !== keeperId))]
  if (!duplicates.length) throw new ApiError(400, 'bad_request', 'Name at least one duplicate track')
  if (duplicates.length > MUSIC_LIMITS.trackBatchMax) {
    throw new ApiError(400, 'bad_request', `At most ${MUSIC_LIMITS.trackBatchMax} tracks may be merged at once`)
  }
  const keeper = await store.trackRow(keeperId)
  if (!keeper) throw ApiError.notFound('The track to keep does not exist')
  const found = await store.getTracks(duplicates)
  if (found.length !== duplicates.length) throw ApiError.notFound('One of the duplicate tracks does not exist')

  const statements: D1PreparedStatement[] = []
  for (const chunk of idChunks(duplicates)) {
    const marks = chunk.map((_, index) => `?${index + 2}`).join(', ')
    const keeperMarks = chunk.map((_, index) => `?${index + 3}`).join(', ')
    const active = await store.db.prepare(
      `SELECT COUNT(*) AS count FROM music_download
        WHERE user_id = ?1 AND track_id IN (${marks}) AND status IN ('queued', 'running', 'paused')`,
    ).bind(store.userId, ...chunk).first<{ count: number }>()
    if ((active?.count ?? 0) > 0) {
      throw new ApiError(409, 'conflict', 'Pause or cancel duplicate downloads before merging their tracks')
    }
    statements.push(
      store.db.prepare(
        `INSERT OR IGNORE INTO music_playlist_item (user_id, playlist_id, track_id, position, added_at)
         SELECT user_id, playlist_id, ?1, position, added_at FROM music_playlist_item
          WHERE user_id = ?2 AND track_id IN (${keeperMarks})`,
      ).bind(keeperId, store.userId, ...chunk),
      store.db.prepare(`DELETE FROM music_playlist_item WHERE user_id = ?1 AND track_id IN (${marks})`)
        .bind(store.userId, ...chunk),
      store.db.prepare(
        `INSERT OR IGNORE INTO music_favorite (user_id, track_id, created_at, pinned_at)
         SELECT user_id, ?1, MIN(created_at), MAX(pinned_at) FROM music_favorite
          WHERE user_id = ?2 AND track_id IN (${keeperMarks}) GROUP BY user_id`,
      ).bind(keeperId, store.userId, ...chunk),
      store.db.prepare(`DELETE FROM music_favorite WHERE user_id = ?1 AND track_id IN (${marks})`)
        .bind(store.userId, ...chunk),
      store.db.prepare(`UPDATE music_history SET track_id = ?1 WHERE user_id = ?2 AND track_id IN (${keeperMarks})`)
        .bind(keeperId, store.userId, ...chunk),
      store.db.prepare(
        `INSERT INTO music_play_daily (user_id, day, track_id, plays, duration_ms)
         SELECT user_id, day, ?1, SUM(plays), SUM(duration_ms) FROM music_play_daily
          WHERE user_id = ?2 AND track_id IN (${keeperMarks}) GROUP BY user_id, day
         ON CONFLICT(user_id, day, track_id) DO UPDATE SET
           plays = music_play_daily.plays + excluded.plays,
           duration_ms = music_play_daily.duration_ms + excluded.duration_ms`,
      ).bind(keeperId, store.userId, ...chunk),
      store.db.prepare(`DELETE FROM music_play_daily WHERE user_id = ?1 AND track_id IN (${marks})`)
        .bind(store.userId, ...chunk),
      // Two downloads of the same quality/format can exist on keeper and duplicate; keep the keeper's
      // row and drop the duplicate mapping before the shared unique constraint can abort the merge.
      store.db.prepare(`UPDATE OR IGNORE music_download SET track_id = ?1 WHERE user_id = ?2 AND track_id IN (${keeperMarks})`)
        .bind(keeperId, store.userId, ...chunk),
      store.db.prepare(`DELETE FROM music_download WHERE user_id = ?1 AND track_id IN (${marks})`)
        .bind(store.userId, ...chunk),
    )
  }
  statements.push(store.db.prepare(
    `UPDATE music_playlist_item
        SET position = (
          SELECT ranked.position FROM (
            SELECT rowid AS item_rowid,
                   ROW_NUMBER() OVER (PARTITION BY playlist_id ORDER BY position, added_at, track_id) - 1 AS position
              FROM music_playlist_item WHERE user_id = ?1
          ) ranked WHERE ranked.item_rowid = music_playlist_item.rowid
        )
      WHERE user_id = ?1`,
  ).bind(store.userId))
  await store.runStatements(statements)
  const removed = await store.deleteTracks(duplicates)
  return { removed: removed.removed, queuedObjects: removed.queuedObjects }
}
