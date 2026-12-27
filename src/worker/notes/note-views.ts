/** Saved note property views, server-side filter/sort compilation, and property key metadata. */
import type { D1Database } from '@cloudflare/workers-types'
import type {
  NotePropertyKeyInfo,
  NotePropertyTablePage,
  NotePropertyTableRow,
  NoteSummary,
  NoteView,
  NoteViewConfig,
  NoteViewFilter,
  NoteViewSort,
} from '@shared/types'
import {
  NOTE_VIEW_LIMITS,
  validateNoteViewConfig,
} from '@shared/note-views'
import { parsePropertyValueDate } from '@shared/property-values'
import { NOTE_COLUMNS, toNoteSummary, type NoteRow } from '../db/rows'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { rewriteQueueStatement } from '../db/writes'

interface NoteViewRow {
  id: string
  name: string
  config_json: string
  order_key: string
  created_at: number
  updated_at: number
}

interface PropertyKeyRow {
  key_key: string
  key: string
  count: number
  last_updated_at: number
  hidden: number
  alias: string
  order_key: string
}

interface PropertyValueRow {
  note_id: string
  key: string
  key_key: string
  ordinal: number
  kind: string
  is_array: number
  value_text: string | null
  value_number: number | null
  value_boolean: number | null
  value_date: number | null
}

const MAX_VIEWS_PER_USER = NOTE_VIEW_LIMITS.viewsPerUser
const MAX_NAME_CHARS = NOTE_VIEW_LIMITS.name
const RESERVED_PROPERTY_KEYS = new Set(['title', 'tags'])

function cleanViewName(value: unknown): string {
  if (typeof value !== 'string') throw ApiError.badRequest('name must be a string')
  const name = value.trim()
  if (!name || [...name].length > MAX_NAME_CHARS) throw ApiError.badRequest('name is not valid')
  return name
}

function parseConfig(raw: string): NoteViewConfig {
  try {
    const validation = validateNoteViewConfig(JSON.parse(raw) as unknown)
    if (validation.ok) return validation.config
  } catch (error) {
    console.warn('[inkstone] Stored note view config is invalid:', error instanceof Error ? error.message : error)
  }
  return { columns: [] }
}

function toView(row: NoteViewRow): NoteView {
  return {
    id: row.id,
    name: row.name,
    config: parseConfig(row.config_json),
    orderKey: row.order_key,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function validatedConfig(raw: unknown): NoteViewConfig {
  if (raw === undefined) return { columns: [] }
  const validation = validateNoteViewConfig(raw)
  if (!validation.ok) throw ApiError.badRequest(validation.error)
  return validation.config
}

export async function listNoteViews(db: D1Database, userId: string): Promise<NoteView[]> {
  const { results } = await db
    .prepare(`SELECT id, name, config_json, order_key, created_at, updated_at FROM note_views WHERE user_id = ? ORDER BY order_key ASC, created_at ASC`)
    .bind(userId)
    .all<NoteViewRow>()
  return results.map(toView)
}

export async function createNoteView(
  db: D1Database,
  userId: string,
  input: { name?: unknown; config?: unknown },
): Promise<NoteView> {
  const name = cleanViewName(input.name)
  const config = validatedConfig(input.config)
  const count = await db.prepare(`SELECT COUNT(*) AS total FROM note_views WHERE user_id = ?`).bind(userId).first<{ total: number }>()
  if ((count?.total ?? 0) >= MAX_VIEWS_PER_USER) throw ApiError.badRequest('View limit reached')
  const id = newId()
  const now = Date.now()
  const row: NoteViewRow = {
    id,
    name,
    config_json: JSON.stringify(config),
    order_key: `${String(now).padStart(15, '0')}-${id.slice(-6)}`,
    created_at: now,
    updated_at: now,
  }
  await db
    .prepare(`INSERT INTO note_views (id, user_id, name, config_json, order_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(row.id, userId, row.name, row.config_json, row.order_key, row.created_at, row.updated_at)
    .run()
  return toView(row)
}

export async function updateNoteView(
  db: D1Database,
  userId: string,
  id: string,
  input: { name?: unknown; config?: unknown },
): Promise<NoteView> {
  const existing = await db
    .prepare(`SELECT id, name, config_json, order_key, created_at, updated_at FROM note_views WHERE id = ? AND user_id = ?`)
    .bind(id, userId)
    .first<NoteViewRow>()
  if (!existing) throw ApiError.notFound('View not found')
  const name = input.name === undefined ? existing.name : cleanViewName(input.name)
  const config = input.config === undefined ? parseConfig(existing.config_json) : validatedConfig(input.config)
  const updatedAt = Date.now()
  const row: NoteViewRow = {
    ...existing,
    name,
    config_json: JSON.stringify(config),
    updated_at: updatedAt,
  }
  await db
    .prepare(`UPDATE note_views SET name = ?, config_json = ?, updated_at = ? WHERE id = ? AND user_id = ?`)
    .bind(row.name, row.config_json, row.updated_at, id, userId)
    .run()
  return toView(row)
}

export async function deleteNoteView(db: D1Database, userId: string, id: string): Promise<void> {
  const outcome = await db.prepare(`DELETE FROM note_views WHERE id = ? AND user_id = ?`).bind(id, userId).run()
  if ((outcome.meta?.changes ?? 0) === 0) throw ApiError.notFound('View not found')
}

function bind(params: unknown[], value: unknown): string {
  params.push(value)
  return `?${params.length}`
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`)
}

function epochOf(value: string | number): number {
  if (typeof value === 'number') return value
  const parsed = parsePropertyValueDate(value)
  return parsed ? parsed.time : Date.parse(value)
}

function leafCondition(filter: Extract<NoteViewFilter, { key: string }>, params: unknown[]): string {
  const keyKey = filter.key.trim().toLocaleLowerCase()
  if (filter.op === 'tagHas') {
    const tag = bind(params, String(filter.value ?? '').trim().toLocaleLowerCase())
    return `EXISTS (SELECT 1 FROM note_tags nt JOIN tags t ON t.id = nt.tag_id AND t.user_id = n.user_id WHERE nt.note_id = n.id AND lower(t.name) = ${tag})`
  }
  const keyParam = bind(params, keyKey)
  const base = `np.user_id = n.user_id AND np.note_id = n.id AND np.key_key = ${keyParam}`
  const exists = (condition: string) => `EXISTS (SELECT 1 FROM note_properties np WHERE ${base} AND (${condition}))`
  const notExistsValue = `NOT EXISTS (SELECT 1 FROM note_properties np WHERE ${base} AND np.value_text IS NOT NULL AND np.value_text <> '')`
  const op = filter.op
  if (op === 'isEmpty') return notExistsValue
  if (op === 'notEmpty') return `NOT (${notExistsValue})`
  if (op === 'dateBetween') {
    const pair = Array.isArray(filter.value) ? filter.value : []
    const from = epochOf(pair[0] ?? '')
    const to = epochOf(pair[1] ?? '')
    if (!Number.isFinite(from) || !Number.isFinite(to)) throw ApiError.badRequest('dateBetween needs valid dates')
    const a = bind(params, from)
    const b = bind(params, to)
    return exists(`np.value_date >= ${a} AND np.value_date <= ${b}`)
  }
  const value = filter.value
  if (op === 'contains' || op === 'startsWith') {
    const text = String(value ?? '').trim()
    const pattern = op === 'contains' ? `%${escapeLike(text.toLocaleLowerCase())}%` : `${escapeLike(text.toLocaleLowerCase())}%`
    const like = bind(params, pattern)
    return exists(`lower(COALESCE(np.value_text, '')) LIKE ${like} ESCAPE '\\'`)
  }
  if (op === 'eq' || op === 'neq') {
    let condition: string
    if (typeof value === 'number') condition = `np.value_number = ${bind(params, value)}`
    else if (typeof value === 'boolean') condition = `np.value_boolean = ${bind(params, value ? 1 : 0)}`
    else condition = `lower(COALESCE(np.value_text, '')) = ${bind(params, String(value ?? '').trim().toLocaleLowerCase())}`
    return op === 'eq' ? exists(condition) : `NOT ${exists(condition)}`
  }
  const numeric = typeof value === 'number'
  const text = typeof value === 'string' ? value : String(value ?? '')
  const parsedDate = numeric ? null : epochOf(text)
  const comparator = op === 'gt' ? '>' : op === 'gte' ? '>=' : op === 'lt' ? '<' : '<='
  if (numeric) {
    return exists(`np.value_number ${comparator} ${bind(params, value)}`)
  }
  if (Number.isFinite(parsedDate)) {
    return exists(`np.value_date ${comparator} ${bind(params, parsedDate)}`)
  }
  return exists(`np.value_text ${comparator} ${bind(params, text)}`)
}

function compileFilter(filter: NoteViewFilter, params: unknown[]): string {
  if ('and' in filter && Array.isArray(filter.and)) {
    return `(${filter.and.map((child) => compileFilter(child, params)).join(' AND ')})`
  }
  if ('or' in filter && Array.isArray(filter.or)) {
    return `(${filter.or.map((child) => compileFilter(child, params)).join(' OR ')})`
  }
  if ('not' in filter && filter.not) {
    return `(NOT ${compileFilter(filter.not, params)})`
  }
  return leafCondition(filter as Extract<NoteViewFilter, { key: string }>, params)
}

export function sortExpression(key: string, params: unknown[]): string {
  const lower = key.trim().toLocaleLowerCase()
  if (lower === 'title') return `COALESCE(n.title, '')`
  if (lower === 'updatedat' || lower === 'updated_at') return `n.updated_at`
  const keyParam = bind(params, lower)
  const valueExpr = `CASE
    WHEN np.kind = 'number' THEN np.value_number
    WHEN np.kind = 'date' OR np.value_date IS NOT NULL THEN np.value_date
    WHEN np.kind = 'boolean' THEN np.value_boolean
    ELSE np.value_text
  END`
  return `COALESCE((SELECT ${valueExpr} FROM note_properties np WHERE np.user_id = n.user_id AND np.note_id = n.id AND np.key_key = ${keyParam} ORDER BY np.ordinal ASC LIMIT 1), '')`
}

export function encodeCursor(value: { id: string; v: unknown[] }): string {
  return btoa(encodeURIComponent(JSON.stringify(value)))
}

export function decodeCursor(raw: string): { id: string; v: unknown[] } {
  try {
    const parsed = JSON.parse(decodeURIComponent(atob(raw))) as { id?: unknown; v?: unknown }
    if (typeof parsed.id !== 'string' || !Array.isArray(parsed.v)) throw new Error('shape')
    return { id: parsed.id, v: parsed.v }
  } catch (error) {
    console.warn('[inkstone] Invalid note view cursor:', error instanceof Error ? error.message : error)
    throw ApiError.badRequest('cursor is not valid')
  }
}

async function loadProperties(
  db: D1Database,
  userId: string,
  ids: string[],
): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>()
  if (ids.length === 0) return out
  const placeholders = ids.map((_, index) => `?${index + 2}`).join(', ')
  const { results } = await db
    .prepare(
      `SELECT note_id, key, key_key, ordinal, kind, is_array, value_text, value_number, value_boolean, value_date
         FROM note_properties WHERE user_id = ?1 AND note_id IN (${placeholders})
        ORDER BY note_id ASC, key_key ASC, ordinal ASC`,
    )
    .bind(userId, ...ids)
    .all<PropertyValueRow>()
  const grouped = new Map<string, Map<string, PropertyValueRow[]>>()
  for (const row of results) {
    let note = grouped.get(row.note_id)
    if (!note) {
      note = new Map()
      grouped.set(row.note_id, note)
    }
    const values = note.get(row.key_key) ?? []
    values.push(row)
    note.set(row.key_key, values)
  }
  for (const [noteId, keys] of grouped) {
    const properties: Record<string, unknown> = {}
    for (const values of keys.values()) {
      const first = values[0]!
      const decoded = values.map((row) => row.kind === 'number'
        ? row.value_number
        : row.kind === 'boolean'
          ? row.value_boolean === 1
          : row.value_text ?? '')
      properties[first.key] = first.is_array === 1
        ? values.length === 1 && decoded[0] === '' ? [] : decoded
        : decoded[0]
    }
    out.set(noteId, properties)
  }
  return out
}

export async function noteViewRows(
  db: D1Database,
  userId: string,
  viewId: string,
  cursorRaw: string,
  limit: number,
): Promise<NotePropertyTablePage> {
  const viewRow = await db
    .prepare(`SELECT id, name, config_json, order_key, created_at, updated_at FROM note_views WHERE id = ? AND user_id = ?`)
    .bind(viewId, userId)
    .first<NoteViewRow>()
  if (!viewRow) throw ApiError.notFound('View not found')
  const config = parseConfig(viewRow.config_json)
  const effective: NoteViewSort[] = []
  const seenSort = new Set<string>()
  if (config.groupBy) {
    effective.push({ key: config.groupBy.key, dir: config.groupBy.dir })
    seenSort.add(config.groupBy.key.toLocaleLowerCase())
  }
  for (const spec of config.sort ?? []) {
    const lower = spec.key.toLocaleLowerCase()
    if (seenSort.has(lower)) continue
    seenSort.add(lower)
    effective.push(spec)
  }
  const safeLimit = Math.min(Math.max(Math.trunc(limit) || 50, 1), NOTE_VIEW_LIMITS.pageLimit)
  const cursor = cursorRaw ? decodeCursor(cursorRaw) : null
  const params: unknown[] = []
  const expressions = effective.map((spec, index) => `${sortExpression(spec.key, params)} AS s${index}`)
  const where = [`n.user_id = ${bind(params, userId)}`, `n.deleted_at IS NULL`, `n.is_encrypted = 0`]
  if (config.filters) where.push(compileFilter(config.filters, params))
  const inner = `SELECT ${NOTE_COLUMNS}${expressions.length ? `, ${expressions.join(', ')}` : ''} FROM notes n WHERE ${where.join(' AND ')}`
  const orderParts = effective.map((spec, index) => `q.s${index} ${spec.dir === 'desc' ? 'DESC' : 'ASC'}`)
  orderParts.push('q.id ASC')
  let keyset = ''
  if (cursor) {
    if (cursor.v.length !== effective.length) throw ApiError.badRequest('cursor does not match view sort')
    let condition = `q.id > ${bind(params, cursor.id)}`
    for (let index = effective.length - 1; index >= 0; index--) {
      const comparator = effective[index]!.dir === 'desc' ? '<' : '>'
      const value = bind(params, cursor.v[index])
      condition = `(q.s${index} ${comparator} ${value} OR (q.s${index} = ${value} AND ${condition}))`
    }
    keyset = ` WHERE ${condition}`
  }
  const limitParam = bind(params, safeLimit + 1)
  const sql = `SELECT * FROM (${inner}) q${keyset} ORDER BY ${orderParts.join(', ')} LIMIT ${limitParam}`
  const fetched = (await db.prepare(sql).bind(...params).all<NoteRow & Record<string, unknown>>()).results
  const page = fetched.slice(0, safeLimit)
  if (!page.length) return { rows: [], nextCursor: null }
  const ids = page.map((row) => row.id)
  const properties = await loadProperties(db, userId, ids)
  const rows: NotePropertyTableRow[] = page.map((row) => ({
    note: toNoteSummary(row) as NoteSummary,
    properties: properties.get(row.id) ?? {},
  }))
  const nextCursor = fetched.length > safeLimit
    ? encodeCursor({ id: page[page.length - 1]!.id, v: effective.map((_, index) => page[page.length - 1]![`s${index}`]) })
    : null
  return { rows, nextCursor }
}

export async function listPropertyKeys(db: D1Database, userId: string): Promise<NotePropertyKeyInfo[]> {
  const { results } = await db
    .prepare(
      `SELECT p.key_key AS key_key, MAX(p.key) AS key, COUNT(DISTINCT p.note_id) AS count,
              MAX(n.updated_at) AS last_updated_at,
              COALESCE(MAX(pr.hidden), 0) AS hidden,
              COALESCE(MAX(pr.alias), '') AS alias,
              COALESCE(MAX(pr.order_key), '') AS order_key
         FROM note_properties p
         JOIN notes n ON n.id = p.note_id AND n.user_id = p.user_id
         LEFT JOIN note_property_prefs pr ON pr.user_id = p.user_id AND pr.key = p.key_key
        WHERE p.user_id = ? AND n.deleted_at IS NULL AND n.is_encrypted = 0
        GROUP BY p.key_key`,
    )
    .bind(userId)
    .all<PropertyKeyRow>()
  return results
    .map((row) => ({
      key: row.key,
      keyKey: row.key_key,
      count: row.count,
      lastUpdatedAt: row.last_updated_at,
      hidden: row.hidden === 1,
      alias: row.alias,
      orderKey: row.order_key,
    }))
    .sort((left, right) => {
      const leftOrder = left.orderKey || '\uffff'
      const rightOrder = right.orderKey || '\uffff'
      return leftOrder.localeCompare(rightOrder) || right.count - left.count || left.key.localeCompare(right.key)
    })
}

function cleanPrefKey(value: unknown): string {
  if (typeof value !== 'string') throw ApiError.badRequest('key must be a string')
  const key = value.trim().toLocaleLowerCase()
  if (!key || key.length > NOTE_VIEW_LIMITS.key) throw ApiError.badRequest('key is not valid')
  return key
}

export async function updatePropertyPref(
  db: D1Database,
  userId: string,
  input: { key?: unknown; hidden?: unknown; alias?: unknown; orderKey?: unknown },
): Promise<{ key: string; keyKey: string; hidden: boolean; alias: string; orderKey: string }> {
  const key = cleanPrefKey(input.key)
  const existing = await db
    .prepare(`SELECT hidden, alias, order_key FROM note_property_prefs WHERE user_id = ? AND key = ?`)
    .bind(userId, key)
    .first<{ hidden: number; alias: string; order_key: string }>()
  let hidden = existing?.hidden === 1
  let alias = existing?.alias ?? ''
  let orderKey = existing?.order_key ?? ''
  if (input.hidden !== undefined) {
    if (typeof input.hidden !== 'boolean') throw ApiError.badRequest('hidden must be a boolean')
    hidden = input.hidden
  }
  if (input.alias !== undefined) {
    if (typeof input.alias !== 'string') throw ApiError.badRequest('alias must be a string')
    alias = [...input.alias.trim()].slice(0, MAX_NAME_CHARS).join('')
  }
  if (input.orderKey !== undefined) {
    if (typeof input.orderKey !== 'string' || input.orderKey.length > MAX_NAME_CHARS || /[\u0000-\u001f]/.test(input.orderKey)) {
      throw ApiError.badRequest('orderKey is not valid')
    }
    orderKey = input.orderKey
  }
  await db
    .prepare(
      `INSERT INTO note_property_prefs (user_id, key, hidden, alias, order_key)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, key) DO UPDATE SET hidden = excluded.hidden, alias = excluded.alias, order_key = excluded.order_key`,
    )
    .bind(userId, key, hidden ? 1 : 0, alias, orderKey)
    .run()
  return { key, keyKey: key, hidden, alias, orderKey }
}

export async function renamePropertyPref(
  db: D1Database,
  userId: string,
  fromKey: string,
  toKey: string,
  from: string,
  to: string,
): Promise<void> {
  const existing = await db
    .prepare('SELECT hidden, alias, order_key FROM note_property_prefs WHERE user_id = ? AND key = ?')
    .bind(userId, fromKey)
    .first<{ hidden: number; alias: string; order_key: string }>()
  const statements = [rewriteQueueStatement(db, userId, 'property-rename', fromKey, from, to)]
  if (existing) {
    statements.push(
      db
        .prepare(
          `INSERT INTO note_property_prefs (user_id, key, hidden, alias, order_key)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(user_id, key) DO UPDATE SET hidden = excluded.hidden, alias = excluded.alias, order_key = excluded.order_key`,
        )
        .bind(userId, toKey, existing.hidden, existing.alias, existing.order_key),
      db.prepare('DELETE FROM note_property_prefs WHERE user_id = ? AND key = ?').bind(userId, fromKey),
    )
  }
  await db.batch(statements)
}

export async function deletePropertyPref(db: D1Database, userId: string, keyKey: string, key: string): Promise<void> {
  await db.batch([
    rewriteQueueStatement(db, userId, 'property-delete', keyKey, key, ''),
    db.prepare('DELETE FROM note_property_prefs WHERE user_id = ? AND key = ?').bind(userId, keyKey),
  ])
}

export function validatePropertyRewriteKey(value: unknown, label: string): string {
  if (typeof value !== 'string') throw ApiError.badRequest(`${label} must be a string`)
  const key = value.trim()
  if (!key || [...key].length > 128 || /[\u0000-\u001f]/.test(key)) throw ApiError.badRequest(`${label} is not valid`)
  const lower = key.toLocaleLowerCase()
  if (RESERVED_PROPERTY_KEYS.has(lower)) throw ApiError.badRequest(`${label} is reserved`)
  return key
}