import type { SmartPlaylistCondition, SmartPlaylistRulesV2 } from '@shared/music/model'
import { normalizeSmartPlaylistRulesInput } from '@shared/music/smart-playlist-rules'
import { MusicStore } from './store'

const MAX_IN_CLAUSE_RESULTS = 500

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`)
}

/**
 * Pure parameterized SQL compiler for SmartPlaylistRulesV2. Column names and operators come only
 * from fixed lookup tables; every value travels through bound `?N` parameters (`?1` is always user_id).
 */
export function compileSmartPlaylistQuery(
  rawRules: SmartPlaylistRulesV2,
): { sql: string; params: unknown[] } {
  const rules = normalizeSmartPlaylistRulesInput(rawRules)
  const params: unknown[] = []
  const bind = (value: unknown): string => {
    params.push(value)
    return `?${params.length + 1}`
  }

  const textClause = (col: string, condition: SmartPlaylistCondition, wrapArtist = false): string => {
    const op = condition.op
    const raw = String(condition.value)
    if (wrapArtist) {
      const inner = op === 'eq' ? 'json_extract(je.value, \'$.name\') = ' + bind(raw)
        : op === 'neq' ? 'json_extract(je.value, \'$.name\') <> ' + bind(raw)
          : op === 'contains' ? 'json_extract(je.value, \'$.name\') LIKE ' + bind(`%${escapeLike(raw)}%`) + " ESCAPE '\\'"
            : 'json_extract(je.value, \'$.name\') NOT LIKE ' + bind(`%${escapeLike(raw)}%`) + " ESCAPE '\\'"
      const exists = `EXISTS (SELECT 1 FROM json_each(t.artists) je WHERE ${inner})`
      return op === 'neq' || op === 'notContains' ? `NOT (${exists})` : exists
    }
    const lhs = op === 'neq' || op === 'notContains' ? `COALESCE(${col}, '')` : col
    if (op === 'eq') return `${lhs} = ${bind(raw)}`
    if (op === 'neq') return `${lhs} <> ${bind(raw)}`
    if (op === 'contains') return `${lhs} LIKE ${bind(`%${escapeLike(raw)}%`)} ESCAPE '\\'`
    return `${lhs} NOT LIKE ${bind(`%${escapeLike(raw)}%`)} ESCAPE '\\'`
  }

  const numberClause = (expr: string, condition: SmartPlaylistCondition): string => {
    const op = condition.op
    if (op === 'between') {
      const [min, max] = Array.isArray(condition.value) ? condition.value : [0, 0]
      return `${expr} BETWEEN ${bind(min)} AND ${bind(max)}`
    }
    const val = typeof condition.value === 'number' ? condition.value : 0
    const symbol = op === 'eq' ? '=' : op === 'neq' ? '<>' : op === 'gt' ? '>' : op === 'gte' ? '>=' : op === 'lt' ? '<' : '<='
    return `${expr} ${symbol} ${bind(val)}`
  }

  let needsPlayStats = false
  let needsLastPlayed = false
  const conditionSql = rules.conditions.map((condition) => {
    switch (condition.field) {
      case 'title': return textClause('t.title', condition)
      case 'album': return textClause('t.album', condition)
      case 'genre': return textClause('t.genre', condition)
      case 'format': return textClause('t.format', condition)
      case 'artist': return textClause('t.artists', condition, true)
      case 'durationMs': return numberClause('t.duration_ms', condition)
      case 'bitrate': return numberClause('t.bitrate', condition)
      case 'size': return numberClause('t.size', condition)
      case 'year': return numberClause('t.year', condition)
      case 'createdAt': return numberClause('t.created_at', condition)
      case 'playCount':
        needsPlayStats = true
        return numberClause('COALESCE(pd.play_count, 0)', condition)
      case 'lastPlayedAt':
        needsLastPlayed = true
        return numberClause('COALESCE(lh.last_played_at, 0)', condition)
      case 'favorite': {
        const exists = `EXISTS (SELECT 1 FROM music_favorite mf WHERE mf.user_id = t.user_id AND mf.track_id = t.id)`
        return condition.op === 'isTrue' ? exists : `NOT ${exists}`
      }
    }
  })

  if (rules.sort === 'playCount') needsPlayStats = true
  if (rules.sort === 'lastPlayed') needsLastPlayed = true

  const where: string[] = ['t.user_id = ?1', 't.deleted_at IS NULL']
  if (rules.source !== 'all') where.push(`t.provider = ${bind(rules.source)}`)
  if (rules.favoritesOnly) where.push(`EXISTS (SELECT 1 FROM music_favorite mf WHERE mf.user_id = t.user_id AND mf.track_id = t.id)`)
  const query = rules.query.trim()
  if (query) {
    const like = `%${escapeLike(query)}%`
    const p1 = bind(like)
    const p2 = bind(like)
    const p3 = bind(like)
    where.push(`(t.title LIKE ${p1} ESCAPE '\\' OR t.album LIKE ${p2} ESCAPE '\\' OR t.artists LIKE ${p3} ESCAPE '\\')`)
  }
  if (conditionSql.length > 0) {
    where.push(`(${conditionSql.join(rules.match === 'all' ? ' AND ' : ' OR ')})`)
  }

  const orderBy = (() => {
    switch (rules.sort) {
      case 'title': return 't.title COLLATE NOCASE ASC, t.id ASC'
      case 'duration': return 't.duration_ms DESC, t.id ASC'
      case 'random': return 'RANDOM()'
      case 'playCount': return 'COALESCE(pd.play_count, 0) DESC, t.id ASC'
      case 'lastPlayed': return 'COALESCE(lh.last_played_at, 0) DESC, t.id ASC'
      default: return 't.updated_at DESC, t.id ASC'
    }
  })()

  const joins = [
    needsPlayStats
      ? ' LEFT JOIN (SELECT track_id, SUM(plays) AS play_count FROM music_play_daily WHERE user_id = ?1 GROUP BY track_id) pd ON pd.track_id = t.id'
      : '',
    needsLastPlayed
      ? ' LEFT JOIN (SELECT track_id, MAX(played_at) AS last_played_at FROM music_history WHERE user_id = ?1 GROUP BY track_id) lh ON lh.track_id = t.id'
      : '',
  ].join('')

  const limitPlaceholder = bind(Math.min(MAX_IN_CLAUSE_RESULTS, Math.max(1, rules.limit)))
  return {
    sql: `SELECT t.id FROM music_track t${joins} WHERE ${where.join(' AND ')} ORDER BY ${orderBy} LIMIT ${limitPlaceholder}`,
    params,
  }
}

export interface SmartPlaylistPaging {
  page?: number
  pageSize?: number
}

export interface SmartPlaylistEvaluation {
  items: Awaited<ReturnType<MusicStore['getTracks']>>
  total: number
  page: number
  pageSize: number
  hasMore: boolean
}

export const SMART_PLAYLIST_PAGE_SIZE_MAX = 100

/**
 * Evaluate a smart playlist and optionally slice a stable page.
 *
 * Random ordering is intentionally returned whole on page one: SQLite RANDOM() cannot produce the
 * same shuffle across requests, so paging it would duplicate or skip tracks.
 */
export async function evaluateSmartPlaylistSql(
  db: D1Database,
  userId: string,
  rules: SmartPlaylistRulesV2,
  paging?: SmartPlaylistPaging,
): Promise<SmartPlaylistEvaluation> {
  const compiled = compileSmartPlaylistQuery(rules)
  const { results } = await db.prepare(compiled.sql).bind(userId, ...compiled.params).all<{ id: string }>()
  const allIds = results.map((row) => row.id)
  const total = allIds.length
  let page = 1
  let pageSize = Math.max(1, total)
  let hasMore = false
  let ids = allIds
  const requestedSize = typeof paging?.pageSize === 'number' && Number.isFinite(paging.pageSize)
    ? Math.min(SMART_PLAYLIST_PAGE_SIZE_MAX, Math.max(1, Math.trunc(paging.pageSize)))
    : null
  if (requestedSize !== null && rules.sort !== 'random' && paging) {
    const pageCount = Math.max(1, Math.ceil(total / requestedSize))
    page = Math.min(pageCount, Math.max(1, Math.trunc(paging.page ?? 1)))
    pageSize = requestedSize
    const start = (page - 1) * requestedSize
    ids = allIds.slice(start, start + requestedSize)
    hasMore = start + requestedSize < total
  } else if (requestedSize !== null && rules.sort === 'random' && paging) {
    pageSize = Math.max(1, total)
    page = 1
    hasMore = false
  }
  if (ids.length === 0) return { items: [], total, page, pageSize, hasMore }
  const tracks = await new MusicStore(db, userId).getTracks(ids)
  const byId = new Map(tracks.map((track) => [track.id, track]))
  const ordered = ids.map((id) => byId.get(id)).filter((track): track is NonNullable<typeof track> => track !== undefined)
  return { items: ordered, total, page, pageSize, hasMore }
}
