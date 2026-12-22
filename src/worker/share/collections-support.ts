

import {
  isShareTargetType,
  resolveShareTarget,
  type ShareTarget,
  type ShareTargetRecord,
  type ShareTargetType,
} from '@shared/share-selection'

import { isValidSlug } from '../lib/id'
import { MAX_BATCH_SHARE_IDS } from './organizer'
import { shareSelectionSql, type ShareSqlConditions } from './selection-sql'

export const COLLECTION_MEMBER_SORTS = ['default', 'newest', 'oldest', 'title'] as const

export const MAX_MANUAL_COLLECTION_MEMBERS = MAX_BATCH_SHARE_IDS

export type CollectionMemberSort = (typeof COLLECTION_MEMBER_SORTS)[number]

export function isCollectionMemberSort(value: unknown): value is CollectionMemberSort {
  return typeof value === 'string' && (COLLECTION_MEMBER_SORTS as readonly string[]).includes(value)
}

export const STATEMENT_CHUNK = 50

export interface CollectionTargetRow {
  target_type: string
  target_value: string
}

export type ShareCollectionKind = ShareTargetType | 'manual'

export function collectionTargetType(row: CollectionTargetRow): ShareCollectionKind | null {
  if (row.target_type === 'manual') return 'manual'
  return isShareTargetType(row.target_type) ? row.target_type : null
}

export function collectionTargetRecord(row: CollectionTargetRow): ShareTargetRecord | null {
  return isShareTargetType(row.target_type) ? { type: row.target_type, value: row.target_value } : null
}

export type CollectionScope =
  | { kind: 'manual' }
  | { kind: 'derived'; target: ShareTarget }
  | { kind: 'unreadable' }

export function collectionScope(row: CollectionTargetRow, tagName: string | null): CollectionScope {
  const kind = collectionTargetType(row)
  if (kind === 'manual') return { kind: 'manual' }
  if (!kind) return { kind: 'unreadable' }
  return {
    kind: 'derived',
    target: resolveShareTarget({ type: kind, value: row.target_value }, tagName),
  }
}

export function manualTargetValue(collectionId: string): string {
  return collectionId
}

export function collectionMemberConditions(params: {
  target: ShareTarget | null
  now: number
  firstBind: number
}): ShareSqlConditions {
  return shareSelectionSql({ status: 'active', target: params.target }, params)
}

export interface KeysetField {
  /** The expression compared, qualified by the statement's own alias. */
  expression: string
  /** Whether the list runs high-to-low, which decides the direction of every comparison. */
  descending: boolean
  /** Set when the comparison has to carry its own collation, which is the title's case. */
  nocase?: boolean
  /** The cursor's value this field is paged by. */
  value: (cursor: CollectionCursor) => string | number
}

export interface MemberSortSpec {
  fields: KeysetField[]
  /** How the cursor carries this order's extra field, and null when the three it always carries suffice. */
  cursorField: 'title' | 'sortOrder' | null
}

export const UPDATED_AT_DESC: KeysetField = { expression: 'n.updated_at', descending: true, value: (cursor) => cursor.updatedAt }

export const UPDATED_AT_ASC: KeysetField = { expression: 'n.updated_at', descending: false, value: (cursor) => cursor.updatedAt }

export const SLUG_DESC: KeysetField = { expression: 's.slug', descending: true, value: (cursor) => cursor.slug }

export const SLUG_ASC: KeysetField = { expression: 's.slug', descending: false, value: (cursor) => cursor.slug }

export const IS_PINNED: KeysetField = { expression: 'n.is_pinned', descending: true, value: (cursor) => cursor.isPinned }

export const TITLE: KeysetField = { expression: 'n.title', descending: false, nocase: true, value: (cursor) => cursor.title ?? '' }

export const SORT_ORDER: KeysetField = { expression: 'm.sort_order', descending: false, value: (cursor) => cursor.sortOrder ?? 0 }

export const MEMBER_SORT_SPECS: Record<CollectionMemberSort, MemberSortSpec> = {
  default: { fields: [IS_PINNED, UPDATED_AT_DESC, SLUG_DESC], cursorField: null },
  newest: { fields: [UPDATED_AT_DESC, SLUG_DESC], cursorField: null },
  oldest: { fields: [UPDATED_AT_ASC, SLUG_ASC], cursorField: null },
  title: { fields: [TITLE, SLUG_ASC], cursorField: 'title' },
}

export const MANUAL_SORT: MemberSortSpec = { fields: [SORT_ORDER, SLUG_ASC], cursorField: 'sortOrder' }

export function memberSortSpec(sort: string | null | undefined): MemberSortSpec {
  if (sort === 'newest' || sort === 'oldest' || sort === 'title') return MEMBER_SORT_SPECS[sort]
  return MEMBER_SORT_SPECS.default
}

export function collate(field: KeysetField): string {
  return field.nocase ? ' COLLATE NOCASE' : ''
}

export function orderTerms(spec: MemberSortSpec): string {
  return spec.fields
    .map((field) => `${field.expression}${collate(field)} ${field.descending ? 'DESC' : 'ASC'}`)
    .join(', ')
}

export function keysetCondition(
  spec: MemberSortSpec,
  cursor: CollectionCursor,
  firstBind: number,
): { sql: string; binds: Array<string | number> } {
  const binds: Array<string | number> = spec.fields.map((field) => field.value(cursor))
  const ors: string[] = []
  for (let index = 0; index < spec.fields.length; index += 1) {
    const field = spec.fields[index]!
    const placeholder = `?${firstBind + index}`
    const step = `${field.expression} ${field.descending ? '<' : '>'} ${placeholder}${collate(field)}`
    if (index === 0) {
      ors.push(`(${step})`)
      continue
    }
    const equal = spec
      .fields.slice(0, index)
      .map((before, position) => `${before.expression} = ?${firstBind + position}${collate(before)}`)
    ors.push(`(${equal.join(' AND ')} AND ${step})`)
  }
  return { sql: `(${ors.join(' OR ')})`, binds }
}

export interface CollectionMemberRow {
  title: string
  excerpt: string
  is_pinned: number
  updated_at: number
  slug: string
  password_hash: string | null
  /** Only a hand-picked collection's rows carry the position the owner arranged. */
  sort_order?: number
}

export interface CollectionCursor {
  isPinned: number
  updatedAt: number
  slug: string
  /** Only the title order pages by the note title, which may itself hold the delimiter. */
  title?: string
  /** Only a hand-picked collection pages by the stored position. */
  sortOrder?: number
}

export const MEMBER_COLUMNS = 'n.title, n.excerpt, n.is_pinned, n.updated_at, s.slug, s.password_hash'

export function collectionMembersSql(params: {
  userId: string
  target: ShareTarget
  now: number
  cursor: CollectionCursor | null
  limit: number
  sort?: string | null
}): { sql: string; binds: Array<string | number> } {
  const spec = memberSortSpec(params.sort)
  const member = collectionMemberConditions({ target: params.target, now: params.now, firstBind: 2 })
  const binds: Array<string | number> = [params.userId, ...member.binds]
  let cursorClause = ''
  if (params.cursor) {
    const keyset = keysetCondition(spec, params.cursor, binds.length + 1)
    binds.push(...keyset.binds)
    cursorClause = ` AND ${keyset.sql}`
  }
  binds.push(params.limit)
  return {
    sql: `SELECT ${MEMBER_COLUMNS}
            FROM shares s JOIN notes n ON n.id = s.note_id AND n.user_id = s.user_id
           WHERE s.user_id = ?1 AND n.deleted_at IS NULL AND ${member.conditions.join(' AND ')}${cursorClause}
           ORDER BY ${orderTerms(spec)}
           LIMIT ?${binds.length}`,
    binds,
  }
}

export function collectionMemberCountSql(params: {
  userId: string
  target: ShareTarget
  now: number
}): { sql: string; binds: Array<string | number> } {
  const member = collectionMemberConditions({ target: params.target, now: params.now, firstBind: 2 })
  return {
    sql: `SELECT COUNT(*) AS members
            FROM shares s JOIN notes n ON n.id = s.note_id AND n.user_id = s.user_id
           WHERE s.user_id = ?1 AND n.deleted_at IS NULL AND ${member.conditions.join(' AND ')}`,
    binds: [params.userId, ...member.binds],
  }
}

export function manualCollectionMembersSql(params: {
  userId: string
  collectionId: string
  now: number
  cursor: CollectionCursor | null
  limit: number
}): { sql: string; binds: Array<string | number> } {
  const member = collectionMemberConditions({ target: null, now: params.now, firstBind: 3 })
  const binds: Array<string | number> = [params.userId, params.collectionId, ...member.binds]
  let cursorClause = ''
  if (params.cursor) {
    const keyset = keysetCondition(MANUAL_SORT, params.cursor, binds.length + 1)
    binds.push(...keyset.binds)
    cursorClause = ` AND ${keyset.sql}`
  }
  binds.push(params.limit)
  return {
    sql: `SELECT ${MEMBER_COLUMNS}, m.sort_order
            FROM share_collection_members m
            JOIN shares s ON s.note_id = m.note_id AND s.user_id = ?1
            JOIN notes n ON n.id = s.note_id AND n.user_id = s.user_id
           WHERE m.collection_id = ?2 AND n.deleted_at IS NULL AND ${member.conditions.join(' AND ')}${cursorClause}
           ORDER BY ${orderTerms(MANUAL_SORT)}
           LIMIT ?${binds.length}`,
    binds,
  }
}

export function manualCollectionCountSql(params: {
  userId: string
  collectionId: string
  now: number
}): { sql: string; binds: Array<string | number> } {
  const member = collectionMemberConditions({ target: null, now: params.now, firstBind: 3 })
  return {
    sql: `SELECT COUNT(*) AS members
            FROM share_collection_members m
            JOIN shares s ON s.note_id = m.note_id AND s.user_id = ?1
            JOIN notes n ON n.id = s.note_id AND n.user_id = s.user_id
           WHERE m.collection_id = ?2 AND n.deleted_at IS NULL AND ${member.conditions.join(' AND ')}`,
    binds: [params.userId, params.collectionId, ...member.binds],
  }
}

export function collectionMembersStatement(db: D1Database, params: Parameters<typeof collectionMembersSql>[0]): D1PreparedStatement {
  const query = collectionMembersSql(params)
  return db.prepare(query.sql).bind(...query.binds)
}

export function collectionMemberCountStatement(db: D1Database, params: Parameters<typeof collectionMemberCountSql>[0]): D1PreparedStatement {
  const query = collectionMemberCountSql(params)
  return db.prepare(query.sql).bind(...query.binds)
}

export function manualCollectionMembersStatement(db: D1Database, params: Parameters<typeof manualCollectionMembersSql>[0]): D1PreparedStatement {
  const query = manualCollectionMembersSql(params)
  return db.prepare(query.sql).bind(...query.binds)
}

export function manualCollectionCountStatement(db: D1Database, params: Parameters<typeof manualCollectionCountSql>[0]): D1PreparedStatement {
  const query = manualCollectionCountSql(params)
  return db.prepare(query.sql).bind(...query.binds)
}

export function nextCollectionCursor(rows: CollectionMemberRow[], limit: number, sort: string | null): string | null {
  if (rows.length < limit) return null
  const last = rows[rows.length - 1]
  if (!last) return null
  const cursor: CollectionCursor = { isPinned: last.is_pinned, updatedAt: last.updated_at, slug: last.slug }
  if (sort === 'title') cursor.title = last.title
  if (sort === 'manual') cursor.sortOrder = last.sort_order ?? 0
  return encodeCollectionCursor(cursor)
}

export function encodeCollectionCursor(cursor: CollectionCursor): string {
  // The fourth field, when there is one, is tagged: `t` for a note title (which may itself carry the
  // delimiter, so it travels encoded) and `#` for a hand-picked position. A title can never produce a raw
  // `#`, because encodeURIComponent escapes it.
  const fourth =
    cursor.title !== undefined
      ? `t${encodeURIComponent(cursor.title)}`
      : cursor.sortOrder !== undefined
        ? `#${cursor.sortOrder}`
        : undefined
  const raw =
    fourth === undefined
      ? `${cursor.isPinned}|${cursor.updatedAt}|${cursor.slug}`
      : `${cursor.isPinned}|${cursor.updatedAt}|${cursor.slug}|${fourth}`
  return btoa(raw).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

export function decodeCollectionCursor(raw: string | undefined): CollectionCursor | null {
  if (!raw) return null
  const padded = raw.replaceAll('-', '+').replaceAll('_', '/')
  const decoded = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4))
  const [pinnedText, updatedText, slug, encodedFourth] = decoded.split('|')
  const isPinned = Number(pinnedText)
  const updatedAt = Number(updatedText)
  if (
    (isPinned !== 0 && isPinned !== 1) ||
    !Number.isSafeInteger(updatedAt) ||
    updatedAt < 0 ||
    !slug ||
    !isValidSlug(slug)
  ) {
    throw new Error('invalid collection cursor')
  }
  const cursor: CollectionCursor = { isPinned, updatedAt, slug }
  if (encodedFourth !== undefined) applyCursorFourthField(cursor, encodedFourth)
  return cursor
}

export function applyCursorFourthField(cursor: CollectionCursor, encodedFourth: string): void {
  if (/^#\d+$/.test(encodedFourth)) {
    cursor.sortOrder = Number(encodedFourth.slice(1))
    return
  }
  if (encodedFourth.startsWith('t')) {
    try {
      cursor.title = decodeURIComponent(encodedFourth.slice(1))
      return
    } catch {
      throw new Error('invalid collection cursor')
    }
  }
  throw new Error('invalid collection cursor')
}

export async function collectionTargetName(
  db: D1Database,
  userId: string,
  target: ShareTargetRecord,
): Promise<string | null> {
  const table = target.type === 'folder' ? 'share_folders' : 'share_tags'
  const row = await db
    .prepare(`SELECT name FROM ${table} WHERE id = ?1 AND user_id = ?2`)
    .bind(target.value, userId)
    .first<{ name: string }>()
  return row?.name ?? null
}

export function collectionTargetNameJoin(alias = 'c'): string {
  return `LEFT JOIN share_folders f ON ${alias}.target_type = 'folder' AND f.id = ${alias}.target_value AND f.user_id = ${alias}.user_id
          LEFT JOIN share_tags t ON ${alias}.target_type = 'tag' AND t.id = ${alias}.target_value AND t.user_id = ${alias}.user_id`
}

export function collectionTargetNameSelect(alias = 'c'): string {
  return `CASE ${alias}.target_type WHEN 'folder' THEN f.name ELSE t.name END`
}

export interface ShareCollectionRow {
  id: string
  slug: string
  user_id: string
  target_type: string
  target_value: string
  password_hash: string | null
  expires_at: number | null
  is_enabled: number
  member_sort: string | null
  title: string | null
  created_at: number
  updated_at: number
  /** The owner's list reads the live target name beside the row; a public read does not ask for it. */
  target_name?: string | null
}

export const COLLECTION_COLUMNS = `id, slug, user_id, target_type, target_value, password_hash, expires_at,
            is_enabled, member_sort, title, created_at, updated_at`

export const COLLECTION_COLUMNS_ALIASED = COLLECTION_COLUMNS.split(',').map((column) => `c.${column.trim()}`).join(', ')

export interface ShareCollectionPolicy {
  title: string | null
  /** Already through `hashPassword`, or null for a directory with no passcode. */
  passwordHash: string | null
  expiresAt: number | null
  memberSort: string | null
}

export interface ShareCollectionCreate extends ShareCollectionPolicy {
  targetType: ShareCollectionKind
  /** The folder or tag record id. Ignored for `manual`, whose target is its own id. */
  targetValue: string
}
