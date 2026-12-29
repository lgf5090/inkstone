/**
 * Persistent track lyrics, online lyric cache rows and AI lyric rows.
 *
 * User-owned lyrics (manual, embedded and sidecar) live in `music_track_lyric` without a TTL and keep
 * an embedded backup snapshot. `music_lyric` holds only third-party online provider cache entries.
 * Each function takes the owning `MusicStore` as its first argument; the facade methods in
 * `store.ts` delegate here so database access stays scoped to the store's `user_id`.
 */
import type { MusicStoreContract as MusicStore } from '../store-contract'
import type { MusicAiLyric, MusicAiLyricKind, MusicLyric } from '@shared/music/model'
import { MUSIC_LIMITS } from '@shared/music/constants'
import { utf8ByteLength } from '@shared/text-utils'
import { sanitizeLyricText } from '@shared/music/lyric-text'
import { ApiError } from '../../lib/errors'
import { MUSIC_LYRIC_TTL_MS, toAiLyric, toLyric } from '../store-shared'
import type { MusicLyricInput, MusicAiLyricInput, LyricRow, AiLyricRow } from '../store-shared'

const PERSISTENT_LYRIC_SOURCES = new Set(['manual', 'embedded', 'sidecar'])
const EMPTY_BACKUP_JSON = '{}'
const SYNCED_LINE_PATTERN = /\[\d{1,2}:\d{2}/
const TRACK_LYRIC_COLUMNS = 'user_id, track_id, lrc, tlyric, yrc, roma, source, synced, embedded_backup_json, locked, revision, updated_at'

interface TrackLyricRow {
  user_id: string
  track_id: string
  lrc: string
  tlyric: string
  yrc: string
  roma: string
  source: string
  synced: number
  embedded_backup_json: string
  locked: number
  revision: number
  updated_at: number
}

interface EmbeddedLyricBackup {
  lrc: string
  tlyric: string
  yrc: string
  roma: string
}

function isPersistentSource(source: string): boolean {
  return PERSISTENT_LYRIC_SOURCES.has(source)
}

function assertLyricSize(lrc: string, tlyric: string, yrc: string, roma: string): void {
  const bytes = utf8ByteLength(lrc) + utf8ByteLength(tlyric) + utf8ByteLength(yrc) + utf8ByteLength(roma)
  if (bytes > MUSIC_LIMITS.lyricMaxBytes) {
    throw ApiError.tooLarge(`Lyrics exceed the ${MUSIC_LIMITS.lyricMaxBytes / 1024} KB limit`)
  }
}

function backupJsonOf(lrc: string, tlyric: string, yrc: string, roma: string): string {
  const snapshot: EmbeddedLyricBackup = { lrc, tlyric, yrc, roma }
  return JSON.stringify(snapshot)
}

function hasEmbeddedBackup(row: TrackLyricRow): boolean {
  return row.embedded_backup_json !== '' && row.embedded_backup_json !== EMPTY_BACKUP_JSON
}

function toPersistentLyric(row: TrackLyricRow, trackKey: string): MusicLyric {
  return {
    trackKey,
    source: row.source,
    lrc: row.lrc,
    tlyric: row.tlyric,
    yrc: row.yrc,
    ...(row.roma ? { roma: row.roma } : {}),
    fetchedAt: row.updated_at,
    ...({ revision: row.revision }),
  }
}

function findTrackLyricRow(db: D1Database, userId: string, trackKey: string): Promise<TrackLyricRow | null> {
  return db.prepare(
    `SELECT ${TRACK_LYRIC_COLUMNS} FROM music_track_lyric
     WHERE user_id = ?1 AND track_id = COALESCE(
       (SELECT id FROM music_track WHERE user_id = ?1 AND provider || ':' || provider_id = ?2 LIMIT 1),
       ?2
     )`,
  ).bind(userId, trackKey).first<TrackLyricRow>()
}

async function resolveTrackId(db: D1Database, userId: string, trackKey: string): Promise<string | null> {
  const row = await db.prepare(
    `SELECT id FROM music_track WHERE user_id = ?1 AND provider || ':' || provider_id = ?2 LIMIT 1`,
  ).bind(userId, trackKey).first<{ id: string }>()
  return row?.id ?? null
}

function deleteCacheRowStatement(db: D1Database, userId: string, trackKey: string): D1PreparedStatement {
  return db.prepare(`DELETE FROM music_lyric WHERE user_id = ?1 AND track_key = ?2`).bind(userId, trackKey)
}

async function writePersistentLyric(
  store: MusicStore,
  input: MusicLyricInput,
  source: string,
): Promise<MusicLyric> {
  const existing = await findTrackLyricRow(store.db, store.userId, input.trackKey)
  const lrcInput = sanitizeLyricText(input.lrc ?? '')
  const tlyricInput = sanitizeLyricText(input.tlyric ?? '')
  const yrcInput = sanitizeLyricText(input.yrc ?? '')
  const romaInput = sanitizeLyricText(input.roma === undefined ? (existing?.roma ?? '') : input.roma)

  let lrc = lrcInput
  let tlyric = tlyricInput
  let yrc = yrcInput
  let roma = romaInput
  let nextSource = source
  let locked = source === 'embedded' || source === 'sidecar' ? 0 : 1

  const keepLockedCurrent = source === 'embedded' && existing !== null && existing.locked === 1
  if (keepLockedCurrent) {
    lrc = existing.lrc
    tlyric = existing.tlyric
    yrc = existing.yrc
    roma = existing.roma
    nextSource = existing.source
    locked = existing.locked
  }

  let embeddedBackup = EMPTY_BACKUP_JSON
  if (source === 'embedded') {
    embeddedBackup = backupJsonOf(lrcInput, tlyricInput, yrcInput, romaInput)
  } else if (existing) {
    embeddedBackup = hasEmbeddedBackup(existing) || existing.source !== 'embedded' || !existing.lrc
      ? existing.embedded_backup_json
      : backupJsonOf(existing.lrc, existing.tlyric, existing.yrc, existing.roma)
  }

  assertLyricSize(lrc, tlyric, yrc, roma)
  const synced = SYNCED_LINE_PATTERN.test(lrc) ? 1 : 0
  const trackId = existing?.track_id ?? (await resolveTrackId(store.db, store.userId, input.trackKey)) ?? input.trackKey
  const now = input.fetchedAt ?? Date.now()
  await store.db.batch([
    store.db.prepare(
      `INSERT INTO music_track_lyric (${TRACK_LYRIC_COLUMNS})
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 1, ?11)
       ON CONFLICT(user_id, track_id) DO UPDATE SET
         lrc = excluded.lrc,
         tlyric = excluded.tlyric,
         yrc = excluded.yrc,
         roma = excluded.roma,
         source = excluded.source,
         synced = excluded.synced,
         embedded_backup_json = excluded.embedded_backup_json,
         locked = excluded.locked,
         revision = music_track_lyric.revision + 1,
         updated_at = excluded.updated_at`,
    ).bind(store.userId, trackId, lrc, tlyric, yrc, roma, nextSource, synced, embeddedBackup, locked, now),
    deleteCacheRowStatement(store.db, store.userId, input.trackKey),
  ])
  const row: TrackLyricRow = {
    user_id: store.userId,
    track_id: trackId,
    lrc,
    tlyric,
    yrc,
    roma,
    source: nextSource,
    synced,
    embedded_backup_json: embeddedBackup,
    locked,
    revision: (existing?.revision ?? 0) + 1,
    updated_at: now,
  }
  return toPersistentLyric(row, input.trackKey)
}

export async function saveLyric(store: MusicStore, input: MusicLyricInput): Promise<MusicLyric> {
  const source = input.source ?? 'netease'
  if (isPersistentSource(source)) {
    return writePersistentLyric(store, input, source)
  }

  const existingPersistent = await findTrackLyricRow(store.db, store.userId, input.trackKey)
  if (existingPersistent) {
    return writePersistentLyric(store, input, source)
  }

  const lrc = sanitizeLyricText(input.lrc ?? '')
  const tlyric = sanitizeLyricText(input.tlyric ?? '')
  const yrc = sanitizeLyricText(input.yrc ?? '')
  const cached = input.roma === undefined
    ? await store.db.prepare(
      `SELECT roma FROM music_lyric WHERE user_id = ?1 AND track_key = ?2`,
    ).bind(store.userId, input.trackKey).first<{ roma: string | null }>()
    : null
  const roma = sanitizeLyricText(input.roma === undefined ? (cached?.roma ?? '') : input.roma)
  assertLyricSize(lrc, tlyric, yrc, roma)
  const fetchedAt = input.fetchedAt ?? Date.now()
  await store.db.prepare(
    `INSERT INTO music_lyric (user_id, track_key, source, lrc, tlyric, yrc, roma, fetched_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
     ON CONFLICT(user_id, track_key) DO UPDATE SET
       source = excluded.source,
       lrc = excluded.lrc,
       tlyric = excluded.tlyric,
       yrc = excluded.yrc,
       roma = excluded.roma,
       fetched_at = excluded.fetched_at`,
  ).bind(
    store.userId,
    input.trackKey,
    source,
    lrc,
    tlyric,
    yrc,
    roma,
    fetchedAt,
  ).run()
  return { trackKey: input.trackKey, source, lrc, tlyric, yrc, ...(roma ? { roma } : {}), fetchedAt }
}

export async function getLyric(store: MusicStore,
  trackKey: string,
  options: { now?: number; maxAgeMs?: number } = {},
): Promise<MusicLyric | null> {
  const persistent = await findTrackLyricRow(store.db, store.userId, trackKey)
  if (persistent) return toPersistentLyric(persistent, trackKey)

  const row = await store.db.prepare(
    `SELECT user_id, track_key, source, lrc, tlyric, yrc, roma, fetched_at
       FROM music_lyric
       WHERE user_id = ?1 AND track_key = ?2 AND source NOT IN ('manual', 'embedded', 'sidecar')`,
  ).bind(store.userId, trackKey).first<LyricRow>()
  if (!row) return null
  const now = options.now ?? Date.now()
  const maxAge = options.maxAgeMs ?? MUSIC_LYRIC_TTL_MS
  if (now - row.fetched_at > maxAge) return null
  return toLyric(row)
}

export async function restoreEmbeddedLyric(store: MusicStore, trackKey: string): Promise<MusicLyric | null> {
  const row = await findTrackLyricRow(store.db, store.userId, trackKey)
  if (!row || !hasEmbeddedBackup(row)) return null
  const backup = JSON.parse(row.embedded_backup_json) as Partial<EmbeddedLyricBackup>
  const lrc = typeof backup.lrc === 'string' ? backup.lrc : ''
  const tlyric = typeof backup.tlyric === 'string' ? backup.tlyric : ''
  const yrc = typeof backup.yrc === 'string' ? backup.yrc : ''
  const roma = typeof backup.roma === 'string' ? backup.roma : ''
  const synced = SYNCED_LINE_PATTERN.test(lrc) ? 1 : 0
  const now = Date.now()
  await store.db.batch([
    store.db.prepare(
      `UPDATE music_track_lyric
         SET lrc = ?3, tlyric = ?4, yrc = ?5, roma = ?6, source = 'embedded', synced = ?7,
             locked = 0, revision = revision + 1, updated_at = ?8
       WHERE user_id = ?1 AND track_id = ?2`,
    ).bind(store.userId, row.track_id, lrc, tlyric, yrc, roma, synced, now),
    deleteCacheRowStatement(store.db, store.userId, trackKey),
  ])
  return {
    trackKey,
    source: 'embedded',
    lrc,
    tlyric,
    yrc,
    ...(roma ? { roma } : {}),
    fetchedAt: now,
    ...({ revision: row.revision + 1 }),
  }
}

export async function deleteLyric(store: MusicStore, trackKey: string): Promise<boolean> {
  const persistent = await findTrackLyricRow(store.db, store.userId, trackKey)
  if (persistent) {
    if (hasEmbeddedBackup(persistent)) {
      return (await restoreEmbeddedLyric(store, trackKey)) !== null
    }
    await store.db.batch([
      store.db.prepare(
        `DELETE FROM music_track_lyric WHERE user_id = ?1 AND track_id = ?2`,
      ).bind(store.userId, persistent.track_id),
      deleteCacheRowStatement(store.db, store.userId, trackKey),
    ])
    return true
  }
  const result = await deleteCacheRowStatement(store.db, store.userId, trackKey).run()
  return (result.meta.changes ?? 0) > 0
}

export function deleteTrackLyricStatement(db: D1Database, userId: string, trackId: string): D1PreparedStatement {
  return db.prepare(
    `DELETE FROM music_track_lyric WHERE user_id = ?1 AND track_id = ?2`,
  ).bind(userId, trackId)
}

export function deleteTrackLyricsBatchStatement(db: D1Database, userId: string, idsJson: string): D1PreparedStatement {
  return db.prepare(
    `DELETE FROM music_track_lyric WHERE user_id = ?1 AND track_id IN (SELECT value FROM json_each(?2))`,
  ).bind(userId, idsJson)
}

export async function assertTrackLyricRelocationAllowed(
  db: D1Database,
  userId: string,
  destinationTrackKey: string,
): Promise<void> {
  const conflict = await db.prepare(
    `SELECT track_id FROM music_track_lyric WHERE user_id = ?1 AND track_id = ?2 LIMIT 1`,
  ).bind(userId, destinationTrackKey).first<{ track_id: string }>()
  if (conflict) throw new Error('music_relocation_lyric_conflict')
}

export async function pruneLyrics(store: MusicStore, now = Date.now()): Promise<number> {
  const result = await store.db.prepare(
    `DELETE FROM music_lyric
     WHERE user_id = ?1 AND fetched_at < ?2 AND source NOT IN ('manual', 'embedded', 'sidecar')`,
  ).bind(store.userId, now - MUSIC_LYRIC_TTL_MS).run()
  return result.meta.changes ?? 0
}

export async function clearLyrics(store: MusicStore): Promise<number> {
  const result = await store.db.prepare(
    `DELETE FROM music_lyric WHERE user_id = ?1 AND source NOT IN ('manual', 'embedded', 'sidecar')`,
  ).bind(store.userId).run()
  return result.meta.changes ?? 0
}

export async function getAiLyric(store: MusicStore, 
  trackKey: string,
  kind: MusicAiLyricKind,
  lang: string,
): Promise<MusicAiLyric | null> {
  const row = await store.db.prepare(
    `SELECT user_id, track_key, kind, lang, source_hash, payload, model, created_at, updated_at
       FROM music_lyric_ai WHERE user_id = ?1 AND track_key = ?2 AND kind = ?3 AND lang = ?4`,
  ).bind(store.userId, trackKey, kind, lang).first<AiLyricRow>()
  return row ? toAiLyric(row) : null
}

export async function putAiLyric(store: MusicStore, input: MusicAiLyricInput): Promise<MusicAiLyric> {
  if (utf8ByteLength(input.payload) > MUSIC_LIMITS.lyricMaxBytes) {
    throw ApiError.tooLarge(`AI lyrics exceed the ${MUSIC_LIMITS.lyricMaxBytes / 1024} KB limit`)
  }
  const now = Date.now()
  await store.db.prepare(
    `INSERT INTO music_lyric_ai
       (user_id, track_key, kind, lang, source_hash, payload, model, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
     ON CONFLICT(user_id, track_key, kind, lang) DO UPDATE SET
       source_hash = excluded.source_hash,
       payload = excluded.payload,
       model = excluded.model,
       updated_at = excluded.updated_at`,
  ).bind(
    store.userId,
    input.trackKey,
    input.kind ?? 'translation',
    input.lang,
    input.sourceHash,
    input.payload,
    input.model ?? '',
    now,
  ).run()
  const saved = await store.getAiLyric(input.trackKey, input.kind ?? 'translation', input.lang)
  if (!saved) throw new Error('music_lyric_ai_upsert_failed')
  return saved
}

export async function deleteAiLyricsForTrack(store: MusicStore, trackKey: string): Promise<number> {
  const result = await store.db.prepare(
    `DELETE FROM music_lyric_ai WHERE user_id = ?1 AND track_key = ?2`,
  ).bind(store.userId, trackKey).run()
  return result.meta.changes ?? 0
}
