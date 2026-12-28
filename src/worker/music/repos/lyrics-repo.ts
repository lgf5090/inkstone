/**
 * Cached lyrics and AI lyric rows, with pruning and per-track cleanup.
 *
 * Each function takes the owning `MusicStore` as its first argument; the facade methods in
 * `store.ts` delegate here so database access stays scoped to the store's `user_id`.
 */
import type { MusicStoreContract as MusicStore } from '../store-contract'
import type { MusicAiLyric, MusicAiLyricKind, MusicLyric } from '@shared/music/model'
import { MUSIC_LIMITS } from '@shared/music/constants'
import { utf8ByteLength } from '@shared/text-utils'
import { ApiError } from '../../lib/errors'
import { MUSIC_LYRIC_TTL_MS, toAiLyric, toLyric } from '../store-shared'
import type { MusicLyricInput, MusicAiLyricInput, LyricRow, AiLyricRow } from '../store-shared'

export async function saveLyric(store: MusicStore, input: MusicLyricInput): Promise<MusicLyric> {
  const lrc = input.lrc ?? ''
  const tlyric = input.tlyric ?? ''
  const yrc = input.yrc ?? ''
  const roma = input.roma ?? ''
  const bytes = utf8ByteLength(lrc) + utf8ByteLength(tlyric) + utf8ByteLength(yrc) + utf8ByteLength(roma)
  if (bytes > MUSIC_LIMITS.lyricMaxBytes) {
    throw ApiError.tooLarge(`Lyrics exceed the ${MUSIC_LIMITS.lyricMaxBytes / 1024} KB limit`)
  }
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
    input.source ?? 'netease',
    lrc,
    tlyric,
    yrc,
    roma,
    fetchedAt,
  ).run()
  return { trackKey: input.trackKey, source: input.source ?? 'netease', lrc, tlyric, yrc, ...(roma ? { roma } : {}), fetchedAt }
}

export async function getLyric(store: MusicStore, 
  trackKey: string,
  options: { now?: number; maxAgeMs?: number } = {},
): Promise<MusicLyric | null> {
  const row = await store.db.prepare(
    `SELECT user_id, track_key, source, lrc, tlyric, yrc, roma, fetched_at
       FROM music_lyric WHERE user_id = ?1 AND track_key = ?2`,
  ).bind(store.userId, trackKey).first<LyricRow>()
  if (!row) return null
  const now = options.now ?? Date.now()
  const maxAge = options.maxAgeMs ?? MUSIC_LYRIC_TTL_MS
  if (now - row.fetched_at > maxAge && row.source !== 'manual') return null
  return toLyric(row)
}

export async function deleteLyric(store: MusicStore, trackKey: string): Promise<boolean> {
  const result = await store.db.prepare(
    `DELETE FROM music_lyric WHERE user_id = ?1 AND track_key = ?2`,
  ).bind(store.userId, trackKey).run()
  return (result.meta.changes ?? 0) > 0
}

export async function pruneLyrics(store: MusicStore, now = Date.now()): Promise<number> {
  const result = await store.db.prepare(
    `DELETE FROM music_lyric WHERE user_id = ?1 AND fetched_at < ?2`,
  ).bind(store.userId, now - MUSIC_LYRIC_TTL_MS).run()
  return result.meta.changes ?? 0
}

export async function clearLyrics(store: MusicStore): Promise<number> {
  const result = await store.db.prepare(
    `DELETE FROM music_lyric WHERE user_id = ?1`,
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
