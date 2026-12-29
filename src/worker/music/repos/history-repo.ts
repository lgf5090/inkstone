/**
 * Play history persistence, paged history with track rows and the listening summary.
 *
 * Each function takes the owning `MusicStore` as its first argument; the facade methods in
 * `store.ts` delegate here so database access stays scoped to the store's `user_id`.
 */
import type { MusicStoreContract as MusicStore } from '../store-contract'
import type { MusicHistoryEntry } from '@shared/music/model'
import type { MusicHistorySummary, MusicPage } from '@shared/music/api'
import { ApiError } from '../../lib/errors'
import { newId } from '../../lib/id'
import { TRACK_COLUMNS_T, normalizeMusicPage, normalizeMusicLimit, musicPageOffset, pageOf, toTrack } from '../store-shared'
import { normalizePinyinQuery } from '@shared/pinyin-keys'
import type { MusicListOptions, MusicHistoryInput, MusicHistoryEntryWithTrack, HistoryTrackRow } from '../store-shared'

export async function recordHistory(store: MusicStore, input: MusicHistoryInput): Promise<MusicHistoryEntry | null> {
  if (!(await store.getTrack(input.trackId))) return null
  const playedAt = input.playedAt ?? Date.now()
  const durationPlayed = Math.max(0, Math.trunc(input.durationPlayed ?? 0))
  const completed = input.completed === true
  const recent = await store.db.prepare(
    `SELECT id, track_id, played_at, day, duration_played, completed, context_type, context_id
       FROM music_history
      WHERE user_id = ?1 AND track_id = ?2 AND played_at BETWEEN ?3 AND ?4
      ORDER BY played_at DESC, id DESC LIMIT 1`,
  ).bind(store.userId, input.trackId, playedAt - 30_000, playedAt).first<{
    id: string; track_id: string; played_at: number; day: string; duration_played: number; completed: number; context_type: string; context_id: string
  }>()
  const offset = Math.max(-840, Math.min(840, Math.trunc(input.timezoneOffset ?? 0)))
  const aggregateAt = recent?.played_at ?? playedAt
  const day = recent?.day || new Date(aggregateAt + offset * 60_000).toISOString().slice(0, 10)
  let entry: MusicHistoryEntry
  let deltaPlays = 0
  let deltaDuration = durationPlayed
  const statements: D1PreparedStatement[] = []
  if (recent) {
    deltaPlays = 0
    deltaDuration = Math.max(0, durationPlayed - recent.duration_played)
    entry = {
      id: recent.id,
      trackId: recent.track_id,
      playedAt: recent.played_at,
      durationPlayed: Math.max(recent.duration_played, durationPlayed),
      completed: recent.completed === 1 || completed,
      contextType: recent.context_type || input.contextType || '',
      contextId: recent.context_id || input.contextId || '',
    }
    statements.push(store.db.prepare(
      `UPDATE music_history SET duration_played = ?3, completed = ?4, context_type = ?5, context_id = ?6
        WHERE user_id = ?1 AND id = ?2`,
    ).bind(
      store.userId,
      entry.id,
      entry.durationPlayed,
      entry.completed ? 1 : 0,
      entry.contextType,
      entry.contextId,
    ))
  } else {
    deltaPlays = 1
    entry = {
      id: newId(),
      trackId: input.trackId,
      playedAt,
      durationPlayed,
      completed,
      contextType: input.contextType ?? '',
      contextId: input.contextId ?? '',
    }
    statements.push(store.db.prepare(
      `INSERT INTO music_history
         (user_id, id, track_id, played_at, day, duration_played, completed, context_type, context_id, timezone_offset)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10
        WHERE EXISTS (SELECT 1 FROM music_track WHERE user_id = ?1 AND id = ?3 AND deleted_at IS NULL)
          AND NOT EXISTS (
            SELECT 1 FROM music_history
             WHERE user_id = ?1 AND track_id = ?3 AND played_at BETWEEN ?11 AND ?4
          )`,
    ).bind(
      store.userId,
      entry.id,
      entry.trackId,
      entry.playedAt,
      day,
      entry.durationPlayed,
      entry.completed ? 1 : 0,
      entry.contextType,
      entry.contextId,
      offset,
      playedAt - 30_000,
    ))
    statements.push(store.trimHistoryStatement())
  }
  // Only count the daily aggregate when the history row for this attempt exists (a concurrent
  // duplicate insert that lost the NOT EXISTS guard leaves no row and must not add plays).
  const dailyGuarded = 'AND EXISTS (SELECT 1 FROM music_history WHERE user_id = ?1 AND id = ?6)'
  statements.push(store.db.prepare(
    `INSERT INTO music_play_daily (user_id, day, track_id, plays, duration_ms)
     SELECT ?1, ?2, ?3, ?4, ?5
      WHERE EXISTS (SELECT 1 FROM music_track WHERE user_id = ?1 AND id = ?3 AND deleted_at IS NULL)
        ${dailyGuarded}
     ON CONFLICT(user_id, day, track_id) DO UPDATE SET
       plays = music_play_daily.plays + excluded.plays,
       duration_ms = music_play_daily.duration_ms + excluded.duration_ms`,
  ).bind(store.userId, day, input.trackId, deltaPlays, deltaDuration, entry.id))
  await store.db.batch(statements)
  return entry
}

export async function listHistory(store: MusicStore, options: MusicListOptions = {}): Promise<MusicPage<MusicHistoryEntryWithTrack>> {
  const page = normalizeMusicPage(options.page)
  const limit = normalizeMusicLimit(options.limit)
  const offset = musicPageOffset(page, limit)
  const rawQuery = typeof options.q === 'string' ? options.q.trim().slice(0, 128) : ''
  // `~` escapes LIKE's own wildcards, so a typed % or _ searches for that character instead of
  // widening the match. The value is still bound as a parameter; it is never concatenated into SQL.
  const pattern = rawQuery ? `%${rawQuery.replace(/[~%_]/g, '~$&')}%` : ''
  const literalPrefix = rawQuery ? `${rawQuery.replace(/[~%_]/g, '~$&')}%` : ''
  if (pattern && new TextEncoder().encode(pattern).byteLength > 50) {
    throw ApiError.badRequest('The history search is too long')
  }
  const pinyinQuery = normalizePinyinQuery(rawQuery)
  const pinyinPattern = pinyinQuery ? `%${pinyinQuery}%` : ''
  const pinyinPrefix = pinyinQuery ? `${pinyinQuery}%` : ''
  const literalMatches = (index: string) => `(t.title LIKE ?${index} ESCAPE '~'
    OR EXISTS (SELECT 1 FROM json_each(t.artists) AS artist
                WHERE json_extract(artist.value, '$.name') LIKE ?${index} ESCAPE '~')
    OR t.album LIKE ?${index} ESCAPE '~')`
  const pinyinMatches = (index: string) => `(t.search_pinyin LIKE ?${index} ESCAPE '~'
    OR t.search_initials LIKE ?${index} ESCAPE '~')`
  const matches = `(?2 = '' OR ${literalMatches('2')}
    OR (?3 <> '' AND ${pinyinMatches('3')}))`
  const totalRow = await store.db.prepare(
    `SELECT COUNT(*) AS count FROM music_history h
      JOIN music_track t ON t.user_id = h.user_id AND t.id = h.track_id AND t.deleted_at IS NULL
     WHERE h.user_id = ?1 AND ${matches}`,
  ).bind(store.userId, pattern, pinyinPattern).first<{ count: number }>()
  const total = totalRow?.count ?? 0
  const { results } = await store.db.prepare(
    `SELECT h.id AS history_id, h.track_id AS history_track_id, h.played_at, h.duration_played,
            h.completed, h.context_type, h.context_id, ${TRACK_COLUMNS_T}
       FROM music_history h
       JOIN music_track t ON t.user_id = h.user_id AND t.id = h.track_id AND t.deleted_at IS NULL
      WHERE h.user_id = ?1 AND ${matches}
      ORDER BY CASE
                 WHEN ?6 <> '' AND ${literalMatches('6')} THEN 0
                 WHEN ?7 <> '' AND ${pinyinMatches('7')} THEN 1
                 ELSE 2
               END,
               h.played_at DESC, h.id DESC
      LIMIT ?4 OFFSET ?5`,
  ).bind(store.userId, pattern, pinyinPattern, limit, offset, literalPrefix, pinyinPrefix).all<HistoryTrackRow>()
  const items = results.map((row) => ({
    id: row.history_id,
    trackId: row.history_track_id,
    playedAt: row.played_at,
    durationPlayed: row.duration_played,
    completed: row.completed === 1,
    contextType: row.context_type,
    contextId: row.context_id,
    track: toTrack(row),
  }))
  return pageOf(items, total, offset)
}

export async function historySummary(store: MusicStore, timezoneOffsetMinutes = 0): Promise<MusicHistorySummary> {
  const offset = Math.max(-840, Math.min(840, Math.trunc(timezoneOffsetMinutes)))
  // Derive the day from each play instant in the caller's local offset so summary buckets and the
  // recorded local-history day agree even when the client changes timezone.
  const { results } = await store.db.prepare(
    `SELECT substr(datetime(played_at / 1000 + ?2 * 60, 'unixepoch'), 1, 10) AS day,
            track_id, COUNT(*) AS plays, SUM(duration_played) AS duration_ms
       FROM music_history
      WHERE user_id = ?1
      GROUP BY day, track_id
      ORDER BY day DESC, plays DESC, track_id`,
  ).bind(store.userId, offset).all<{ day: string; track_id: string; plays: number; duration_ms: number }>()
  const perDay = new Map<string, number>()
  const perTrack = new Map<string, number>()
  for (const row of results) {
    perDay.set(row.day, (perDay.get(row.day) ?? 0) + row.plays)
    perTrack.set(row.track_id, (perTrack.get(row.track_id) ?? 0) + row.plays)
  }
  const days = [...perDay.entries()]
    .map(([date, count]) => ({ date, count }))
    .sort((left, right) => left.date.localeCompare(right.date))
  let mostActiveDay: MusicHistorySummary['mostActiveDay'] = null
  for (const day of days) {
    if (
      !mostActiveDay
      || day.count > mostActiveDay.count
      || (day.count === mostActiveDay.count && day.date > mostActiveDay.date)
    ) {
      mostActiveDay = day
    }
  }
  const topRows = [...perTrack.entries()]
    .map(([trackId, count]) => ({ trackId, count }))
    .sort((left, right) => right.count - left.count || left.trackId.localeCompare(right.trackId))
    .slice(0, 5)
  const topTracksById = new Map(
    (await store.getTracks(topRows.map((row) => row.trackId))).map((track) => [track.id, track]),
  )
  const topTracks = topRows.flatMap((row) => {
    const track = topTracksById.get(row.trackId)
    return track ? [{ track, count: row.count }] : []
  })
  const latestRow = await store.db.prepare(
    `SELECT track_id, played_at FROM music_history
      WHERE user_id = ?1 ORDER BY played_at DESC, id DESC LIMIT 1`,
  ).bind(store.userId).first<{ track_id: string; played_at: number }>()
  const latestTrack = latestRow ? await store.getTrack(latestRow.track_id) : null
  return {
    days,
    totalPlays: [...perTrack.values()].reduce((sum, count) => sum + count, 0),
    activeDays: perDay.size,
    topTracks,
    mostActiveDay,
    latest: latestRow && latestTrack ? { playedAt: latestRow.played_at, track: latestTrack } : null,
  }
}

export async function deleteHistoryForTrack(store: MusicStore, trackId: string): Promise<number> {
  const results = await store.db.batch([
    store.db.prepare(`DELETE FROM music_history WHERE user_id = ?1 AND track_id = ?2`).bind(store.userId, trackId),
    store.db.prepare(`DELETE FROM music_play_daily WHERE user_id = ?1 AND track_id = ?2`).bind(store.userId, trackId),
  ])
  return results[0]?.meta.changes ?? 0
}

export async function deleteHistory(store: MusicStore, id: string): Promise<boolean> {
  const row = await store.db.prepare(
    `SELECT track_id, day, duration_played FROM music_history WHERE user_id = ?1 AND id = ?2`,
  ).bind(store.userId, id).first<{ track_id: string; day: string; duration_played: number }>()
  if (!row) return false
  const results = await store.db.batch([
    store.db.prepare(`DELETE FROM music_history WHERE user_id = ?1 AND id = ?2`).bind(store.userId, id),
    store.db.prepare(
      `UPDATE music_play_daily SET plays = MAX(0, plays - 1), duration_ms = MAX(0, duration_ms - ?3)
        WHERE user_id = ?1 AND day = ?2 AND track_id = ?4`,
    ).bind(store.userId, row.day, row.duration_played, row.track_id),
    store.db.prepare(
      `DELETE FROM music_play_daily WHERE user_id = ?1 AND day = ?2 AND track_id = ?3 AND plays <= 0`,
    ).bind(store.userId, row.day, row.track_id),
  ])
  return (results[0]?.meta.changes ?? 0) > 0
}

export async function clearHistory(store: MusicStore): Promise<number> {
  const results = await store.db.batch([
    store.db.prepare(`DELETE FROM music_history WHERE user_id = ?1`).bind(store.userId),
    store.db.prepare(`DELETE FROM music_play_daily WHERE user_id = ?1`).bind(store.userId),
  ])
  return results[0]?.meta.changes ?? 0
}
