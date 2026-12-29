/** Track variant persistence: linked accompaniment versions and future transcoded renditions. */
import type { MusicTrackVariant, MusicTrackVariantKind } from '@shared/music/model'
import { ApiError } from '../../lib/errors'
import type { MusicStoreContract as MusicStore } from '../store-contract'

export interface VariantRow {
  user_id: string
  track_id: string
  kind: string
  quality: string
  target_track_id: string
  status: string
  format: string
  r2_key: string
  size: number | null
  error: string
  created_at: number
  updated_at: number
}

const SELECT_COLUMNS = `user_id, track_id, kind, quality, target_track_id, status, format, r2_key, size, error, created_at, updated_at`

function toVariant(row: VariantRow): MusicTrackVariant {
  return {
    trackId: row.track_id,
    kind: row.kind as MusicTrackVariantKind,
    quality: row.quality,
    targetTrackId: row.target_track_id,
    status: row.status === 'pending' || row.status === 'processing' || row.status === 'failed' ? row.status : 'ready',
    format: row.format,
    r2Key: row.r2_key,
    size: row.size,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export async function getTrackVariant(
  store: MusicStore,
  trackId: string,
  kind: MusicTrackVariantKind,
  quality = '',
): Promise<MusicTrackVariant | null> {
  const row = await store.db.prepare(
    `SELECT ${SELECT_COLUMNS} FROM music_track_variant
      WHERE user_id = ?1 AND track_id = ?2 AND kind = ?3 AND quality = ?4`,
  ).bind(store.userId, trackId, kind, quality).first<VariantRow>()
  return row ? toVariant(row) : null
}

export async function listTrackVariants(store: MusicStore, trackId: string): Promise<MusicTrackVariant[]> {
  const { results } = await store.db.prepare(
    `SELECT ${SELECT_COLUMNS} FROM music_track_variant
      WHERE user_id = ?1 AND track_id = ?2 ORDER BY kind, quality`,
  ).bind(store.userId, trackId).all<VariantRow>()
  return (results ?? []).map(toVariant)
}

export async function setInstrumentalVariant(
  store: MusicStore,
  trackId: string,
  targetTrackId: string,
): Promise<MusicTrackVariant> {
  if (trackId === targetTrackId) throw ApiError.badRequest('A track cannot be its own accompaniment')
  const source = await store.getTrack(trackId)
  if (!source) throw ApiError.notFound('That track does not exist')
  const target = await store.getTrack(targetTrackId)
  if (!target) throw ApiError.notFound('The accompaniment track does not exist')
  const now = Date.now()
  await store.db.prepare(
    `INSERT INTO music_track_variant
       (user_id, track_id, kind, quality, target_track_id, status, format, r2_key, size, error, created_at, updated_at)
     VALUES (?1, ?2, 'instrumental', '', ?3, 'ready', '', '', NULL, '', ?4, ?4)
     ON CONFLICT(user_id, track_id, kind, quality) DO UPDATE SET
       target_track_id = excluded.target_track_id,
       status = 'ready',
       error = '',
       updated_at = excluded.updated_at`,
  ).bind(store.userId, trackId, targetTrackId, now).run()
  const saved = await getTrackVariant(store, trackId, 'instrumental')
  if (!saved) throw new Error('Accompaniment variant could not be read back')
  return saved
}

export async function upsertTranscodeVariant(
  store: MusicStore,
  input: {
    trackId: string
    quality: string
    status: 'pending' | 'processing' | 'ready' | 'failed'
    r2Key?: string
    format?: string
    size?: number | null
    error?: string
  },
): Promise<MusicTrackVariant> {
  const now = Date.now()
  await store.db.prepare(
    `INSERT INTO music_track_variant
       (user_id, track_id, kind, quality, target_track_id, status, format, r2_key, size, error, created_at, updated_at)
     VALUES (?1, ?2, 'transcode', ?3, '', ?4, ?5, ?6, ?7, ?8, ?9, ?9)
     ON CONFLICT(user_id, track_id, kind, quality) DO UPDATE SET
       status = excluded.status,
       format = excluded.format,
       r2_key = excluded.r2_key,
       size = excluded.size,
       error = excluded.error,
       updated_at = excluded.updated_at`,
  ).bind(
    store.userId,
    input.trackId,
    input.quality,
    input.status,
    input.format ?? '',
    input.r2Key ?? '',
    input.size ?? null,
    input.error ?? '',
    now,
  ).run()
  const saved = await getTrackVariant(store, input.trackId, 'transcode', input.quality)
  if (!saved) throw new Error('Transcode variant could not be read back')
  return saved
}

export async function deleteTrackVariant(
  store: MusicStore,
  trackId: string,
  kind: MusicTrackVariantKind,
  quality = '',
): Promise<boolean> {
  const result = await store.db.prepare(
    `DELETE FROM music_track_variant WHERE user_id = ?1 AND track_id = ?2 AND kind = ?3 AND quality = ?4`,
  ).bind(store.userId, trackId, kind, quality).run()
  return Number(result.meta?.changes ?? 0) > 0
}
