import { MEMO_DEFAULT_VISIBILITY } from '@shared/memos/constants'
import type { Memo, MemoLocation } from '@shared/memos/types'
import { ApiError } from '../../lib/errors'
import { isValidId, newId } from '../../lib/id'
import { deriveMemoFields } from '../derive'
import { spaceBelongsToUser } from '../space-access'
import {
  parseBoolean,
  parseContent,
  parseContentCipher,
  parseEncryptedContent,
  parseId,
  parseIdList,
  parseLocation,
  parseMemoSource,
  parseNullableId,
  parseRev,
  parseState,
  parseTagList,
  parseTimestamp,
  parseVisibility,
} from './fields'
import {
  BATCH_ID_CHUNK,
  chunkValues,
  loadMemoRow,
  locationOf,
  readMemo,
  type MemoRow,
} from './hydrate'
import { resolveRelatedMemoIds } from './relations'

const MAX_MEMO_ID_ATTEMPTS = 5

interface AttachmentStateRow {
  id: string
  memo_id: string | null
}

export interface MemoCreateFields {
  id?: unknown
  content?: unknown
  visibility?: unknown
  spaceId?: unknown
  parentId?: unknown
  location?: unknown
  attachmentIds?: unknown
  relatedMemoIds?: unknown
  createdAt?: unknown
  updatedAt?: unknown
  encrypted?: unknown
  contentCipher?: unknown
  source?: unknown
  tags?: unknown
}

export interface MemoPatchFields {
  rev?: unknown
  content?: unknown
  visibility?: unknown
  spaceId?: unknown
  pinned?: unknown
  state?: unknown
  location?: unknown
  attachmentIds?: unknown
  relatedMemoIds?: unknown
  createdAt?: unknown
  updatedAt?: unknown
  encrypted?: unknown
  contentCipher?: unknown
  source?: unknown
  tags?: unknown
}

export type MemoPatchResult =
  | { status: 'missing' }
  | { status: 'conflict'; current: Memo }
  | { status: 'updated'; memo: Memo }

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000)
}

async function readBack(db: D1Database, userId: string, id: string): Promise<Memo> {
  const memo = await readMemo(db, userId, id)
  if (!memo) throw new Error(`memo ${id} could not be read after writing it`)
  return memo
}

export async function createMemo(
  db: D1Database,
  userId: string,
  fields: MemoCreateFields,
): Promise<Memo> {
  const parent = await loadParent(db, userId, fields.parentId)
  const encrypted = fields.encrypted === undefined
    ? false
    : parseBoolean(fields.encrypted, 'encrypted')
  if (encrypted && fields.contentCipher === undefined) {
    throw ApiError.badRequest('contentCipher is required when encrypted is true')
  }
  const sealed = encrypted ? parseContentCipher(fields.contentCipher) : ''
  const source = parseMemoSource(fields.source)
  // The plaintext that accompanies a seal is only a size check; the row keeps the ciphertext alone.
  if (encrypted && fields.content !== undefined) parseEncryptedContent(fields.content)
  const content = encrypted ? '' : parseContent(fields.content)
  if (!encrypted && fields.tags !== undefined) {
    throw ApiError.badRequest('tags may only be sent with an encrypted memo')
  }
  const visibility = fields.visibility === undefined
    ? parent?.visibility ?? MEMO_DEFAULT_VISIBILITY
    : parseVisibility(fields.visibility)
  const spaceId = fields.spaceId === undefined
    ? parent?.space_id ?? null
    : parseNullableId(fields.spaceId, 'spaceId')
  if (spaceId) await assertSpace(db, userId, spaceId)

  let id: string
  if (fields.id === undefined) {
    id = await allocateMemoId(db)
  } else {
    id = parseId(fields.id, 'id')
    if (await memoIdExists(db, id)) throw ApiError.conflict('This memo id is already in use')
  }

  const location = parseLocation(fields.location)
  const derived = encrypted
    ? {
        ...deriveMemoFields('', location !== null),
        tags: fields.tags === undefined ? [] : parseTagList(fields.tags, 'tags'),
      }
    : deriveMemoFields(content, location !== null)
  const explicitAttachments = fields.attachmentIds === undefined
    ? []
    : parseIdList(fields.attachmentIds, 'attachmentIds')
  const attachmentIds = [...new Set([...explicitAttachments, ...derived.attachmentIds])]
  await assertAttachmentsBindable(db, userId, attachmentIds, id)
  const relatedMemoIds = await relatedIdsForCreate(db, userId, fields.relatedMemoIds, id)

  const createdAt = fields.createdAt === undefined
    ? nowSeconds()
    : parseTimestamp(fields.createdAt, 'createdAt')
  const updatedAt = fields.updatedAt === undefined
    ? createdAt
    : parseTimestamp(fields.updatedAt, 'updatedAt')
  const changeAt = nowSeconds()

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO memos_items (
           id, user_id, space_id, parent_id, content, content_search, title, snippet,
           visibility, state, pinned, has_link, has_code, has_task_list, has_incomplete_tasks,
           has_location, location_placeholder, latitude, longitude, encrypted, content_cipher,
           rev, created_at, updated_at
         ) SELECT
           ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'normal', 0, ?10, ?11, ?12, ?13,
           ?14, ?15, ?16, ?17, ?18, ?19, 1, ?20, ?21
         WHERE NOT EXISTS (SELECT 1 FROM memos_items WHERE id = ?1)
           AND (SELECT COUNT(*) FROM memos_attachments a JOIN json_each(?22) j ON j.value = a.id
                 WHERE a.user_id = ?2 AND a.memo_id IS NULL) = ?23`,
      )
      .bind(
        id,
        userId,
        spaceId,
        parent?.id ?? null,
        content,
        derived.contentSearch,
        derived.title,
        derived.snippet,
        visibility,
        derived.hasLink ? 1 : 0,
        derived.hasCode ? 1 : 0,
        derived.hasTaskList ? 1 : 0,
        derived.hasIncompleteTasks ? 1 : 0,
        derived.hasLocation ? 1 : 0,
        location?.placeholder ?? null,
        location?.latitude ?? null,
        location?.longitude ?? null,
        encrypted ? 1 : 0,
        sealed,
        createdAt,
        updatedAt,
        JSON.stringify(attachmentIds),
        attachmentIds.length,
      ),
    db
      .prepare('UPDATE memos_items SET source = ?2, word_count = ?3 WHERE id = ?1 AND user_id = ?4')
      .bind(id, source, encrypted ? 0 : derived.wordCount, userId),
    ...derived.tags.map((tag) =>
      db
        .prepare('INSERT OR IGNORE INTO memos_tags (memo_id, tag) SELECT ?1, ?2 WHERE EXISTS (SELECT 1 FROM memos_items WHERE id = ?1 AND user_id = ?3)')
        .bind(id, tag, userId),
    ),
    ...relatedMemoIds.map((relatedMemoId) =>
      db
        .prepare(
          `INSERT OR IGNORE INTO memos_relations (memo_id, related_memo_id, created_at)
           SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM memos_items WHERE id = ?1 AND user_id = ?4)`,
        )
        .bind(id, relatedMemoId, changeAt, userId),
    ),
    ...attachmentIds.map((attachmentId, index) =>
      db
        .prepare(
          `UPDATE memos_attachments
              SET memo_id = ?1, updated_at = ?2, position = ?3
            WHERE id = ?4 AND user_id = ?5 AND (memo_id IS NULL OR memo_id = ?1)
              AND EXISTS (SELECT 1 FROM memos_items WHERE id = ?1 AND user_id = ?5)`,
        )
        .bind(id, changeAt, index + 1, attachmentId, userId),
    ),
    db
      .prepare(`INSERT INTO memos_changes (user_id, kind, memo_id, at)
                SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM memos_items WHERE id = ?3 AND user_id = ?1)`)
      .bind(userId, parent ? 'comment' : 'memo', id, changeAt),
  ]

  const results = await db.batch(statements)
  if (!results[0]?.meta.changes) {
    throw ApiError.conflict(attachmentIds.length > 0
      ? 'An attachment is already used by another memo'
      : 'This memo id is already in use')
  }
  return readBack(db, userId, id)
}

export async function patchMemo(
  db: D1Database,
  userId: string,
  id: string,
  fields: MemoPatchFields,
): Promise<MemoPatchResult> {
  const current = await loadMemoRow(db, userId, id)
  if (!current) return { status: 'missing' }
  const rev = parseRev(fields.rev)
  if (rev !== current.rev) {
    const memo = await readMemo(db, userId, id)
    return memo ? { status: 'conflict', current: memo } : { status: 'missing' }
  }

  const wasEncrypted = Boolean(current.encrypted)
  const encrypted = fields.encrypted === undefined
    ? wasEncrypted
    : parseBoolean(fields.encrypted, 'encrypted')
  const encryptionChanged = encrypted !== wasEncrypted
  const source = fields.source === undefined ? current.source : parseMemoSource(fields.source)
  const sourceChanged = source !== current.source

  let content: string
  let contentCipher = current.content_cipher
  let requestedTags: string[] | null = null
  if (encrypted) {
    if (!wasEncrypted && fields.contentCipher === undefined) {
      throw ApiError.badRequest('contentCipher is required when encrypted is true')
    }
    // The plaintext itself never travels with a patch: `content` is checked only for its size ceiling,
    // and the sealed value is what the row keeps.
    if (fields.content !== undefined) parseEncryptedContent(fields.content)
    if (fields.contentCipher !== undefined) contentCipher = parseContentCipher(fields.contentCipher)
    if (!contentCipher) throw ApiError.badRequest('contentCipher is required for an encrypted memo')
    content = ''
    if (fields.tags !== undefined) requestedTags = parseTagList(fields.tags, 'tags')
  } else {
    if (wasEncrypted && fields.content === undefined) {
      throw ApiError.badRequest('content is required when removing encryption')
    }
    content = fields.content === undefined ? current.content : parseContent(fields.content)
    if (fields.contentCipher !== undefined) {
      throw ApiError.badRequest('contentCipher is only used with an encrypted memo')
    }
    contentCipher = ''
    if (fields.tags !== undefined) {
      throw ApiError.badRequest('tags may only be sent with an encrypted memo')
    }
  }
  const contentChanged = content !== current.content || encryptionChanged
  const cipherChanged = contentCipher !== current.content_cipher
  const visibility = fields.visibility === undefined
    ? current.visibility
    : parseVisibility(fields.visibility)
  let spaceId = current.space_id
  if (fields.spaceId !== undefined) {
    spaceId = parseNullableId(fields.spaceId, 'spaceId')
    if (spaceId && spaceId !== current.space_id) await assertSpace(db, userId, spaceId)
  }
  const pinned = fields.pinned === undefined
    ? Boolean(current.pinned)
    : parseBoolean(fields.pinned, 'pinned')
  const state = fields.state === undefined ? current.state : parseState(fields.state)
  const locationProvided = fields.location !== undefined
  const location = locationProvided ? parseLocation(fields.location) : locationOf(current)
  const locationChanged = locationProvided && !sameLocation(location, locationOf(current))
  const derived = contentChanged || locationProvided
    ? deriveMemoFields(encrypted ? '' : content, location !== null)
    : null
  const tagReplacement = encrypted
    ? requestedTags
    : (derived ? derived.tags : null)

  const attachmentReplacement = fields.attachmentIds === undefined
    ? null
    : parseIdList(fields.attachmentIds, 'attachmentIds')
  const contentAttachments = !encrypted && contentChanged ? derived?.attachmentIds ?? [] : []
  const attachmentTargetIds = attachmentReplacement
  const attachmentIdsToBind = attachmentReplacement ?? contentAttachments
  if (attachmentIdsToBind.length) await assertAttachmentsBindable(db, userId, attachmentIdsToBind, id)
  const relatedMemoIds = fields.relatedMemoIds === undefined
    ? null
    : await resolveRelatedMemoIds(db, userId, fields.relatedMemoIds, id)

  const createdAt = fields.createdAt === undefined
    ? current.created_at
    : parseTimestamp(fields.createdAt, 'createdAt')
  const explicitUpdatedAt = fields.updatedAt === undefined
    ? null
    : parseTimestamp(fields.updatedAt, 'updatedAt')
  const shouldBump = contentChanged
    || cipherChanged
    || locationChanged
    || visibility !== current.visibility
    || spaceId !== current.space_id
    || attachmentTargetIds !== null
    || relatedMemoIds !== null
    || explicitUpdatedAt !== null
  const updatedAt = explicitUpdatedAt
    ?? (shouldBump ? Math.max(nowSeconds(), current.updated_at + 1) : current.updated_at)
  const nextRev = current.rev + 1
  const changeAt = nowSeconds()

  // A sealed memo keeps none of the plaintext-derived metadata: no title, snippet, search text or
  // feature flags that were computed before the seal. The tags are structure the reader chose to
  // keep, so they survive unless the browser sent a new set.
  const title = encrypted ? '' : derived?.title ?? current.title
  const snippet = encrypted ? '' : derived?.snippet ?? current.snippet
  const contentSearch = encrypted ? '' : derived?.contentSearch ?? current.content_search
  const hasLink = encrypted ? false : (derived ? derived.hasLink : Boolean(current.has_link))
  const hasCode = encrypted ? false : (derived ? derived.hasCode : Boolean(current.has_code))
  const hasTaskList = encrypted ? false : (derived ? derived.hasTaskList : Boolean(current.has_task_list))
  const hasIncompleteTasks = encrypted
    ? false
    : (derived ? derived.hasIncompleteTasks : Boolean(current.has_incomplete_tasks))
  const hasLocation = derived ? derived.hasLocation : Boolean(current.has_location)

  const guardValues: unknown[] = [id, userId, nextRev, content, updatedAt]
  const guard = (start: number): string =>
    `EXISTS (SELECT 1 FROM memos_items
      WHERE id = ?${start} AND user_id = ?${start + 1} AND rev = ?${start + 2}
        AND content = ?${start + 3} AND updated_at = ?${start + 4})`

  const statements: D1PreparedStatement[] = []
  const snapshotContent = contentChanged || cipherChanged
  if (snapshotContent) {
    statements.push(
      db
        .prepare(
          `INSERT INTO memos_versions (
             id, user_id, memo_id, rev, content, content_cipher, encrypted, tags_json, created_at
           )
           SELECT ?1, ?2, id, rev, content, content_cipher, encrypted,
                  COALESCE((SELECT json_group_array(tag) FROM memos_tags WHERE memo_id = id), '[]'), ?3
             FROM memos_items
            WHERE id = ?4 AND user_id = ?2 AND rev = ?5 AND deleted_at IS NULL`,
        )
        .bind(newId(), userId, changeAt, id, current.rev),
    )
  }
  statements.push(
    db
      .prepare(
        `UPDATE memos_items
            SET content = ?1, content_search = ?2, title = ?3, snippet = ?4, visibility = ?5,
                state = ?6, pinned = ?7, has_link = ?8, has_code = ?9, has_task_list = ?10,
                has_incomplete_tasks = ?11, has_location = ?12, location_placeholder = ?13,
                latitude = ?14, longitude = ?15, rev = ?16, created_at = ?17, updated_at = ?18,
                space_id = ?19, encrypted = ?20, content_cipher = ?21
          WHERE id = ?22 AND user_id = ?23 AND rev = ?24
            AND (SELECT COUNT(*) FROM memos_attachments a JOIN json_each(?25) j ON j.value = a.id
                  WHERE a.user_id = ?23 AND (a.memo_id IS NULL OR a.memo_id = ?22)) = ?26`,
      )
      .bind(
        content,
        contentSearch,
        title,
        snippet,
        visibility,
        state,
        pinned ? 1 : 0,
        hasLink ? 1 : 0,
        hasCode ? 1 : 0,
        hasTaskList ? 1 : 0,
        hasIncompleteTasks ? 1 : 0,
        hasLocation ? 1 : 0,
        location?.placeholder ?? null,
        location?.latitude ?? null,
        location?.longitude ?? null,
        nextRev,
        createdAt,
        updatedAt,
        spaceId,
        encrypted ? 1 : 0,
        contentCipher,
        id,
        userId,
        current.rev,
        JSON.stringify(attachmentIdsToBind),
        attachmentIdsToBind.length,
      ),
  )

  if (tagReplacement !== null) {
    statements.push(
      db
        .prepare(`DELETE FROM memos_tags WHERE memo_id = ?1 AND ${guard(2)}`)
        .bind(id, ...guardValues),
      ...tagReplacement.map((tag) =>
        db
          .prepare(`INSERT OR IGNORE INTO memos_tags (memo_id, tag) SELECT ?1, ?2 WHERE ${guard(3)}`)
          .bind(id, tag, ...guardValues),
      ),
    )
  }

  if (relatedMemoIds !== null) {
    statements.push(
      db
        .prepare(`DELETE FROM memos_relations WHERE memo_id = ?1 AND ${guard(2)}`)
        .bind(id, ...guardValues),
      ...relatedMemoIds.map((relatedMemoId) =>
        db
          .prepare(
            `INSERT OR IGNORE INTO memos_relations (memo_id, related_memo_id, created_at)
             SELECT ?1, ?2, ?3 WHERE ${guard(4)}`,
          )
          .bind(id, relatedMemoId, changeAt, ...guardValues),
      ),
    )
  }

  if (attachmentTargetIds !== null) {
    if (attachmentTargetIds.length === 0) {
      statements.push(
        db
          .prepare(
            `UPDATE memos_attachments
                SET memo_id = NULL, updated_at = ?1
              WHERE user_id = ?2 AND memo_id = ?3 AND ${guard(4)}`,
          )
          .bind(changeAt, userId, id, ...guardValues),
      )
    } else {
      statements.push(
        db
          .prepare(
            `UPDATE memos_attachments
                SET memo_id = NULL, updated_at = ?1
              WHERE user_id = ?2 AND memo_id = ?3
                AND id NOT IN (SELECT value FROM json_each(?4)) AND ${guard(5)}`,
          )
          .bind(changeAt, userId, id, JSON.stringify(attachmentTargetIds), ...guardValues),
      )
    }
  }

  for (const [index, attachmentId] of attachmentIdsToBind.entries()) {
    statements.push(
      db
        .prepare(
          `UPDATE memos_attachments
              SET memo_id = ?1, updated_at = ?2, position = ?3
            WHERE user_id = ?4 AND id = ?5
              AND (memo_id IS NULL OR memo_id = ?1) AND ${guard(6)}`,
        )
        .bind(id, changeAt, index + 1, userId, attachmentId, ...guardValues),
    )
  }

  statements.push(
    db
      .prepare(
        `INSERT INTO memos_changes (user_id, kind, memo_id, at)
         SELECT ?1, ?2, ?3, ?4 WHERE ${guard(5)}`,
      )
      .bind(userId, current.parent_id ? 'comment' : 'memo', id, changeAt, ...guardValues),
  )
  if (snapshotContent) {
    statements.push(
      db
        .prepare(`UPDATE memos_items SET word_count = ?2 WHERE id = ?1 AND ${guard(3)}`)
        .bind(id, encrypted ? 0 : derived?.wordCount ?? current.word_count, ...guardValues),
    )
  }
  if (sourceChanged) {
    statements.push(
      db
        .prepare(`UPDATE memos_items SET source = ?2 WHERE id = ?1 AND ${guard(3)}`)
        .bind(id, source, ...guardValues),
    )
  }

  const results = await db.batch(statements)
  if (!results[snapshotContent ? 1 : 0]?.meta.changes) {
    const latest = await readMemo(db, userId, id)
    return latest ? { status: 'conflict', current: latest } : { status: 'missing' }
  }
  return { status: 'updated', memo: await readBack(db, userId, id) }
}

export async function restoreMemo(
  db: D1Database,
  userId: string,
  id: string,
): Promise<Memo | null> {
  const current = await loadMemoRow(db, userId, id, true)
  if (!current) return null
  const updatedAt = Math.max(nowSeconds(), current.updated_at + 1)
  await db.batch([
    db
      .prepare(
        `UPDATE memos_items
            SET deleted_at = NULL,
                state = CASE WHEN ?3 = 1 AND parent_id IS NULL THEN 'normal' ELSE state END,
                rev = rev + 1, updated_at = ?4
          WHERE user_id = ?2 AND (id = ?1 OR parent_id = ?1)`,
      )
      .bind(id, userId, current.deleted_at === null && current.parent_id === null ? 1 : 0, updatedAt),
    db
      .prepare('INSERT INTO memos_changes (user_id, kind, memo_id, at) VALUES (?1, ?2, ?3, ?4)')
      .bind(userId, current.parent_id ? 'comment' : 'memo', id, nowSeconds()),
  ])
  return readMemo(db, userId, id)
}

function sameLocation(left: MemoLocation | null, right: MemoLocation | null): boolean {
  if (left === null || right === null) return left === right
  return left.placeholder === right.placeholder
    && left.latitude === right.latitude
    && left.longitude === right.longitude
}

async function loadParent(db: D1Database, userId: string, value: unknown): Promise<MemoRow | null> {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || !isValidId(value)) {
    throw ApiError.badRequest('parentId must be a memo id')
  }
  const parent = await loadMemoRow(db, userId, value)
  if (!parent) throw ApiError.notFound('Parent memo not found')
  if (parent.parent_id) throw ApiError.badRequest('Replies are one level deep')
  if (parent.state !== 'normal') throw ApiError.badRequest('Archived memos cannot receive comments')
  return parent
}

async function assertSpace(db: D1Database, userId: string, spaceId: string): Promise<void> {
  if (!(await spaceBelongsToUser(db, userId, spaceId))) {
    throw ApiError.badRequest('The selected space does not exist')
  }
}

async function memoIdExists(db: D1Database, id: string): Promise<boolean> {
  const row = await db
    .prepare('SELECT id FROM memos_items WHERE id = ?1')
    .bind(id)
    .first<{ id: string }>()
  return row !== null
}

async function allocateMemoId(db: D1Database): Promise<string> {
  for (let attempt = 0; attempt < MAX_MEMO_ID_ATTEMPTS; attempt++) {
    const id = newId()
    if (!(await memoIdExists(db, id))) return id
  }
  throw ApiError.conflict('Could not allocate a memo id. Try again')
}

async function assertAttachmentsBindable(
  db: D1Database,
  userId: string,
  attachmentIds: readonly string[],
  memoId: string,
): Promise<void> {
  if (!attachmentIds.length) return
  const rows: AttachmentStateRow[] = []
  for (const chunk of chunkValues(attachmentIds, BATCH_ID_CHUNK)) {
    const placeholders = chunk.map((_, index) => `?${index + 2}`).join(', ')
    const { results } = await db
      .prepare(
        `SELECT id, memo_id FROM memos_attachments
          WHERE user_id = ?1 AND id IN (${placeholders})`,
      )
      .bind(userId, ...chunk)
      .all<AttachmentStateRow>()
    rows.push(...results)
  }
  const byId = new Map(rows.map((row) => [row.id, row]))
  for (const id of attachmentIds) {
    const row = byId.get(id)
    if (!row) throw ApiError.badRequest(`Attachment ${id} was not found`)
    if (row.memo_id !== null && row.memo_id !== memoId) {
      throw ApiError.badRequest(`Attachment ${id} is already used by another memo`)
    }
  }
}

async function relatedIdsForCreate(
  db: D1Database,
  userId: string,
  value: unknown,
  memoId: string,
): Promise<string[]> {
  if (value === undefined || value === null) return []
  return resolveRelatedMemoIds(db, userId, value, memoId)
}
