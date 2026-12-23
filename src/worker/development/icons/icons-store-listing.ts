/** Icon library filtered queries and asset read methods. */
import type { IconAssetDetail, IconAssetSummary, IconCounts, IconPage, IconTagSummary } from '@shared/development/icons/types'
import { ICON_RECENT_DAYS } from '@shared/development/icons/limits'
import { decodeIconCursor, encodeIconCursor } from '@shared/development/icons/cursor'
import { ICON_BRAND_PREFIXES, ICON_FILL_PREFIXES } from '@shared/development/icons/builtins'
import { parseIconSearch } from '@shared/development/icons/search-syntax'
import { ApiError } from '../../lib/errors'
import { userShard } from './r2'
import { ASSET_COLUMNS, assetDetail, assetSummary, nullableNumber, number, tagSummary, text } from './icons-store-support'
import type { Row } from './icons-store-support'
export async function countsFor(db: D1Database, userId: string, _shard: string): Promise<IconCounts> {
  // The smart-view rows are five conditional sums over one scan of the user's assets, with exactly the
  // predicates the grid uses (favorites/pinned state, the 30-day recent window, a null collection).
  // Counting them with five separate queries made every bootstrap scan the whole library five times.
  const cutoff = Date.now() - ICON_RECENT_DAYS * 24 * 60 * 60 * 1000
  const [smart, collections, tags, formats, colorModes, styles] = await Promise.all([
    db.prepare(
      `SELECT COUNT(*) AS all_rows,
              SUM(CASE WHEN COALESCE(s.favorited, 0) = 1 THEN 1 ELSE 0 END) AS favorites,
              SUM(CASE WHEN COALESCE(s.pinned, 0) = 1 THEN 1 ELSE 0 END) AS pinned,
              SUM(CASE WHEN s.last_used_at >= ?2 THEN 1 ELSE 0 END) AS recent,
              SUM(CASE WHEN a.collection_id IS NULL THEN 1 ELSE 0 END) AS uncategorized
         FROM development_icons_assets a
         LEFT JOIN development_icons_user_state s ON s.user_id = a.user_id AND s.asset_id = a.id
        WHERE a.user_id = ?1 AND a.deleted_at IS NULL`,
    ).bind(userId, cutoff).first<{ all_rows: number; favorites: number; pinned: number; recent: number; uncategorized: number }>(),
    db.prepare(
      `SELECT collection_id AS id, COUNT(*) AS n FROM development_icons_assets
        WHERE user_id = ?1 AND deleted_at IS NULL AND collection_id IS NOT NULL GROUP BY collection_id`,
    ).bind(userId).all<{ id: string; n: number }>(),
    db.prepare(
      `SELECT l.tag_id AS id, COUNT(*) AS n FROM development_icons_tag_links l
        JOIN development_icons_assets a ON a.user_id = l.user_id AND a.id = l.asset_id
        WHERE l.user_id = ?1 AND a.deleted_at IS NULL GROUP BY l.tag_id`,
    ).bind(userId).all<{ id: string; n: number }>(),
    db.prepare(
      `SELECT format AS id, COUNT(*) AS n FROM development_icons_assets WHERE user_id = ?1 AND deleted_at IS NULL GROUP BY format`,
    ).bind(userId).all<{ id: string; n: number }>(),
    db.prepare(
      `SELECT (${colorModeCase('a')}) AS color_key, COUNT(*) AS n
         FROM development_icons_assets a WHERE a.user_id = ?1 AND a.deleted_at IS NULL GROUP BY color_key`,
    ).bind(userId).all<{ color_key: string; n: number }>(),
    db.prepare(
      `SELECT (${styleCase('a', 'c')}) AS style_key, COUNT(*) AS n
         FROM development_icons_assets a
         LEFT JOIN development_icons_collections c ON c.user_id = a.user_id AND c.id = a.collection_id
        WHERE a.user_id = ?1 AND a.deleted_at IS NULL
        GROUP BY style_key`,
    ).bind(userId).all<{ style_key: string; n: number }>(),
  ])
  return {
    all: number(smart?.all_rows),
    favorites: number(smart?.favorites),
    pinned: number(smart?.pinned),
    recent: number(smart?.recent),
    uncategorized: number(smart?.uncategorized),
    collections: Object.fromEntries((collections.results ?? []).map((row) => [row.id, row.n])),
    tags: Object.fromEntries((tags.results ?? []).map((row) => [row.id, row.n])),
    formats: Object.fromEntries((formats.results ?? []).map((row) => [row.id, row.n])),
    // The two fixed facets are always present, even at zero, so a client never has to guess whether a
    // missing key means "empty bucket" or "not counted".
    colorModes: {
      mono: Number((colorModes.results ?? []).find((row) => row.color_key === 'mono')?.n ?? 0),
      multi: Number((colorModes.results ?? []).find((row) => row.color_key === 'multi')?.n ?? 0),
    },
    styles: {
      line: Number((styles.results ?? []).find((row) => row.style_key === 'line')?.n ?? 0),
      fill: Number((styles.results ?? []).find((row) => row.style_key === 'fill')?.n ?? 0),
      duotone: Number((styles.results ?? []).find((row) => row.style_key === 'duotone')?.n ?? 0),
      brand: Number((styles.results ?? []).find((row) => row.style_key === 'brand')?.n ?? 0),
    },
  }
}

export interface IconListInput {
  limit: number
  cursor?: string
  q?: string
  collectionId?: string
  collections?: string[]
  tagId?: string
  tags?: string[]
  format?: string
  formats?: string[]
  style?: 'line' | 'fill' | 'duotone' | 'brand'
  colorMode?: 'mono' | 'multi'
  sizeMin?: number
  sizeMax?: number
  from?: number
  to?: number
  state: string
  sort: string
  direction?: 'asc' | 'desc'
}

export function sqlList(values: readonly string[]): string {
  return values.map((value) => `'${value.replace(/'/g, "''")}'`).join(', ')
}

/**
 * One exhaustive style partition, shared by the sidebar counts and the style filter.
 *
 * The old predicate asked "is this collection a line set?" and let everything else fall through, so a
 * mixed library such as Remix left most of its outline icons in no bucket at all: the four style rows
 * added up to far less than the library total. This expression answers for every row — duotone, brand,
 * fill or line — and the filter is derived from the same text, so a count can never disagree with the
 * list it describes.
 */
export function styleCase(asset = 'a', collection = 'c'): string {
  const brand = sqlList(ICON_BRAND_PREFIXES)
  const fill = sqlList(ICON_FILL_PREFIXES)
  return `CASE
      WHEN ${asset}.name_key LIKE '%-duotone%' THEN 'duotone'
      WHEN ${collection}.slug IN (${brand}) THEN 'brand'
      WHEN ${asset}.name_key LIKE '%-fill%' OR ${asset}.name_key LIKE '%-solid%' OR ${collection}.slug IN (${fill}) THEN 'fill'
      ELSE 'line'
    END`
}

/** Rows written before the colour detector existed read as mono, so the two colour chips still add up. */
export function colorModeCase(asset = 'a'): string {
  return `CASE WHEN ${asset}.color_mode = 'multi' THEN 'multi' ELSE 'mono' END`
}

export function styleCondition(style: NonNullable<IconListInput['style']>): string {
  return `(${styleCase('a', 'c')}) = '${style}'`
}

export function cursorCondition(sort: string, cursor: { key: string | number; id: string }, direction: 'asc' | 'desc'): { sql: string; values: unknown[] } {
  const column = sort === 'name' ? 'a.name_key' : sort === 'updated' ? 'a.updated_at' : sort === 'used' ? 'COALESCE(s.last_used_at, 0)' : 'a.created_at'
  const operator = direction === 'asc' ? '>' : '<'
  return {
    sql: `(${column} ${operator} ? OR (${column} = ? AND a.id ${operator} ?))`,
    values: [cursor.key, cursor.key, cursor.id],
  }
}

export interface AssetFilter {
  where: string[]
  values: unknown[]
}

/**
 * The filter half of the list query, shared with `countAssets`.
 *
 * Every facet number in the sidebar or filter panel is produced by the same predicate the grid uses,
 * so "count says 3, the grid shows 12" cannot happen again — there is only one definition of each filter.
 * Callers append their own cursor or LIMIT afterwards.
 */
export async function buildAssetFilter(db: D1Database, userId: string, input: Partial<IconListInput>): Promise<AssetFilter> {
  const where: string[] = ['a.user_id = ?1', 'a.deleted_at IS NULL']
  const values: unknown[] = [userId]
  const add = (sql: string, value: unknown): void => {
    values.push(value)
    where.push(sql.replace('?', `?${values.length}`))
  }
  const addIn = (column: string, ids: readonly string[]): void => {
    const marks = ids.map((id) => {
      values.push(id)
      return `?${values.length}`
    })
    where.push(`${column} IN (${marks.join(', ')})`)
  }
  const syntax = parseIconSearch(input.q ?? '')
  const searchText = syntax.text.trim()
  let searchRowIds: number[] | null = null
  if (searchText.length >= 3) {
    const query = `"${searchText.replace(/"/g, '""')}"`
    const matches = await db.prepare(
      `SELECT rowid FROM development_icons_fts WHERE development_icons_fts MATCH ?1 AND user_id = ?2 LIMIT 80`,
    ).bind(query, userId).all<{ rowid: number }>()
    searchRowIds = (matches.results ?? []).map((row) => row.rowid)
    if (!searchRowIds.length) return { where: ['0 = 1'], values: [userId] }
  }
  if (input.collectionId) add('a.collection_id = ?', input.collectionId)
  if (input.collections?.length) addIn('a.collection_id', input.collections)
  if (input.format) add('a.format = ?', input.format)
  if (input.formats?.length) addIn('a.format', input.formats)
  if (input.tagId) add('EXISTS (SELECT 1 FROM development_icons_tag_links l WHERE l.user_id = a.user_id AND l.asset_id = a.id AND l.tag_id = ?)', input.tagId)
  if (input.tags?.length) {
    const marks = input.tags.map((tagId) => {
      values.push(tagId)
      return `?${values.length}`
    })
    where.push(`EXISTS (SELECT 1 FROM development_icons_tag_links l WHERE l.user_id = a.user_id AND l.asset_id = a.id AND l.tag_id IN (${marks.join(', ')}))`)
  }
  if (input.style) where.push(styleCondition(input.style))
  if (input.colorMode) add(`(${colorModeCase('a')}) = ?`, input.colorMode)
  if (input.sizeMin !== undefined) add('COALESCE(a.width, 0) >= ?', input.sizeMin)
  if (input.sizeMax !== undefined) add('COALESCE(a.width, 0) <= ?', input.sizeMax)
  if (input.from !== undefined) add('a.created_at >= ?', input.from)
  if (input.to !== undefined) add('a.created_at <= ?', input.to)
  if (input.state === 'favorites') where.push('COALESCE(s.favorited, 0) = 1')
  if (input.state === 'pinned') where.push('COALESCE(s.pinned, 0) = 1')
  // The sidebar's "recent" is the same window the list applies; before, the count used 30 days while the
  // list accepted any use ever, so an old library showed 0 in the rail and a non-zero grid.
  if (input.state === 'recent') add('s.last_used_at >= ?', Date.now() - ICON_RECENT_DAYS * 24 * 60 * 60 * 1000)
  if (input.state === 'uncategorized') where.push('a.collection_id IS NULL')
  if (syntax.tags.length) {
    for (const tagName of syntax.tags) {
      values.push(tagName)
      const mark = `?${values.length}`
      where.push(`EXISTS (SELECT 1 FROM development_icons_tag_links l JOIN development_icons_tags t ON t.user_id = l.user_id AND t.id = l.tag_id WHERE l.user_id = a.user_id AND l.asset_id = a.id AND t.name_key = ${mark})`)
    }
  }
  if (syntax.format) add('a.format = ?', syntax.format)
  if (syntax.collectionId) add('a.collection_id = ?', syntax.collectionId)
  if (syntax.favorite) where.push('COALESCE(s.favorited, 0) = 1')
  if (syntax.pinned) where.push('COALESCE(s.pinned, 0) = 1')
  if (syntax.recent) add('s.last_used_at >= ?', Date.now() - ICON_RECENT_DAYS * 24 * 60 * 60 * 1000)
  if (syntax.colorMode) add(`(${colorModeCase('a')}) = ?`, syntax.colorMode)
  if (syntax.usedMin !== undefined) add('COALESCE(s.use_count, 0) >= ?', syntax.usedMin)
  if (syntax.usedMax !== undefined) add('COALESCE(s.use_count, 0) <= ?', syntax.usedMax)
  if (syntax.license) add("LOWER(COALESCE(a.license, '')) LIKE ? ESCAPE '\\'", `%${syntax.license.replace(/[\\%_]/g, '\\$&')}%`)
  if (syntax.author) add("LOWER(COALESCE(a.author, '')) LIKE ? ESCAPE '\\'", `%${syntax.author.replace(/[\\%_]/g, '\\$&')}%`)
  if (syntax.source) add("LOWER(COALESCE(a.source_url, '')) LIKE ? ESCAPE '\\'", `%${syntax.source.replace(/[\\%_]/g, '\\$&')}%`)
  if (searchText) {
    const query = searchText
    if (query.length >= 3 && searchRowIds) {
      const marks = searchRowIds.map((rowid) => {
        values.push(rowid)
        return `?${values.length}`
      })
      where.push(`a.rowid IN (${marks.join(', ')})`)
    } else if (query.length < 3) {
      // A percent or underscore a reader types is a character in the name, not a wildcard.
      const escaped = query.toLowerCase().replace(/[\\%_]/g, '\\$&')
      add("a.name_key LIKE ? ESCAPE '\\'", `${escaped}%`)
    }
  }
  return { where, values }
}

export async function countFiltered(db: D1Database, where: readonly string[], values: readonly unknown[]): Promise<number> {
  const row = await db.prepare(
    `SELECT COUNT(*) AS n
       FROM development_icons_assets a
       LEFT JOIN development_icons_collections c ON c.user_id = a.user_id AND c.id = a.collection_id
       LEFT JOIN development_icons_user_state s ON s.user_id = a.user_id AND s.asset_id = a.id
      WHERE ${where.join(' AND ')}`,
  ).bind(...values).first<{ n: number }>()
  return number(row?.n)
}

/** The number of icons a filter holds — the same predicate the grid pages through. */
export async function countAssets(db: D1Database, userId: string, input: Partial<IconListInput> = {}): Promise<number> {
  const { where, values } = await buildAssetFilter(db, userId, input)
  return countFiltered(db, where, values)
}

export async function listAssets(db: D1Database, userId: string, input: IconListInput): Promise<IconPage<IconAssetSummary>> {
  const shard = await userShard(userId)
  const { where, values } = await buildAssetFilter(db, userId, input)
  // The total is measured over the filters, before the cursor narrows the page, so the toolbar can
  // say how many icons the current selection holds even while the grid streams in later pages.
  const total = await countFiltered(db, where, values)
  const cursor = input.cursor ? decodeIconCursor(input.cursor) : null
  if (input.cursor && !cursor) throw ApiError.badRequest('The cursor is not valid')
  const direction = input.direction ?? (input.sort === 'name' ? 'asc' : 'desc')
  if (cursor) {
    const condition = cursorCondition(input.sort, cursor, direction)
    let offset = values.length
    values.push(...condition.values)
    const shifted = condition.sql.replace(/\?/g, () => `?${++offset}`)
    where.push(shifted)
  }
  const column = input.sort === 'name'
    ? 'a.name_key'
    : input.sort === 'updated'
      ? 'a.updated_at'
      : input.sort === 'used'
        ? 'COALESCE(s.last_used_at, 0)'
        : 'a.created_at'
  const order = `${column} ${direction === 'asc' ? 'ASC' : 'DESC'}, a.id ${direction === 'asc' ? 'ASC' : 'DESC'}`
  const limit = input.limit
  values.push(limit + 1)
  const rows = await db.prepare(
    `SELECT ${ASSET_COLUMNS}, COALESCE(s.favorited, 0) AS favorited, COALESCE(s.pinned, 0) AS pinned
       FROM development_icons_assets a
       LEFT JOIN development_icons_collections c ON c.user_id = a.user_id AND c.id = a.collection_id
       LEFT JOIN development_icons_user_state s ON s.user_id = a.user_id AND s.asset_id = a.id
      WHERE ${where.join(' AND ')}
      ORDER BY ${order}
      LIMIT ?${values.length}`,
  ).bind(...values).all<Row>()
  const results = rows.results ?? []
  const items = results.slice(0, limit)
  const tagMap = await tagsForAssets(db, userId, items.map((row) => text(row.id)))
  const mapped = items.map((row) => assetSummary(
    row,
    shard,
    tagMap.get(text(row.id)) ?? [],
    number(row.favorited) === 1,
    number(row.pinned) === 1,
  ))
  const last = items.at(-1)
  const nextCursor = last && results.length > limit
    ? encodeIconCursor({
        sort: input.sort as never,
        key: input.sort === 'name' ? text(last.name_key) : input.sort === 'updated' ? number(last.updated_at) : input.sort === 'used' ? number(last.last_used_at) : number(last.created_at),
        id: text(last.id),
      })
    : null
  return { items: mapped, nextCursor, hasMore: results.length > limit, total }
}

export async function tagsForAssets(db: D1Database, userId: string, ids: string[]): Promise<Map<string, IconTagSummary[]>> {
  const map = new Map<string, IconTagSummary[]>()
  if (!ids.length) return map
  for (let index = 0; index < ids.length; index += 90) {
    const slice = ids.slice(index, index + 90)
    const placeholders = slice.map((_, offset) => `?${offset + 2}`).join(', ')
    const rows = await db.prepare(
      `SELECT l.asset_id, l.tag_id, t.name, t.color
         FROM development_icons_tag_links l
         JOIN development_icons_tags t ON t.user_id = l.user_id AND t.id = l.tag_id
        WHERE l.user_id = ?1 AND l.asset_id IN (${placeholders})
        ORDER BY t.sort_order, t.created_at`,
    ).bind(userId, ...slice).all<Row>()
    for (const row of rows.results ?? []) {
      const assetId = text(row.asset_id)
      const list = map.get(assetId) ?? []
      list.push(tagSummary(row))
      map.set(assetId, list)
    }
  }
  return map
}

export async function getAsset(db: D1Database, userId: string, id: string): Promise<IconAssetDetail> {
  const shard = await userShard(userId)
  const row = await db.prepare(
    `SELECT ${ASSET_COLUMNS}, COALESCE(s.favorited, 0) AS favorited, COALESCE(s.pinned, 0) AS pinned,
            COALESCE(s.use_count, 0) AS use_count, s.last_used_at
       FROM development_icons_assets a
       LEFT JOIN development_icons_user_state s ON s.user_id = a.user_id AND s.asset_id = a.id
      WHERE a.user_id = ?1 AND a.id = ?2 AND a.deleted_at IS NULL`,
  ).bind(userId, id).first<Row>()
  if (!row) throw ApiError.notFound('The icon was not found')
  const tagMap = await tagsForAssets(db, userId, [id])
  return assetDetail(row, shard, tagMap.get(id) ?? [], number(row.favorited) === 1, number(row.pinned) === 1, number(row.use_count), nullableNumber(row.last_used_at))
}
