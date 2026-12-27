/** Keeps tags, backlinks, full-text indexes, and change records consistent with note writes. */
import { countText, deriveExcerpt, extractTags, extractWikiLinks, normalizeLinkKey } from '@shared/markdown-utils'
import { indexNoteProperties, notePropertyRowsJson } from '@shared/note-properties'
import { noteTaskReminderRows } from './note-task-reminders'
import { newId } from '../lib/id'


export type ChangeEntity = 'note' | 'folder' | 'tag' | 'settings' | 'profile' | 'site' | 'project' | 'bookmark' | 'note-view' | 'property' | 'note-view' | 'property'
export type ChangeOp = 'upsert' | 'delete'

export const FTS_QUEUE_CONFLICT_SQL = `ON CONFLICT(user_id, note_id) DO UPDATE SET
  kind = excluded.kind,
  created_at = CASE
    WHEN excluded.created_at > fts_index_queue.created_at THEN excluded.created_at
    ELSE fts_index_queue.created_at + 1
  END`


export const LINK_TARGET_SUBQUERY = `(SELECT candidate.id FROM notes candidate
  WHERE candidate.user_id = links.user_id AND candidate.deleted_at IS NULL
    AND candidate.title_key = links.target_key
  ORDER BY candidate.created_at ASC, candidate.id ASC LIMIT 1)`

/** Extracts the cached response's note id so legacy rows without note_id can still be matched. */
export function mcpOperationNoteIdSql(column: string): string {
  return `COALESCE(
    CASE WHEN json_valid(${column}) THEN json_extract(${column}, '$.id') END,
    CASE WHEN json_valid(${column}) THEN json_extract(${column}, '$.note.id') END
  )`
}

/** Fan-out above this size is deferred to the background rewrite queue. */
export const INLINE_REWRITE_LIMIT = 20

/**
 * Candidate note bodies one rewrite window reads at a time.
 *
 * A hub note referenced by thousands of others must not pin every candidate body in the isolate
 * before the first write happens, and the title and tag rename paths window themselves the same way.
 */
export const REWRITE_LOAD_CHUNK = 10

/** Guarded rewrites run at once inside one window — the same number the two rename paths used to each spell out. */
export const REWRITE_CONCURRENCY = 5

/**
 * Statements one D1 batch may carry.
 *
 * Every chunked write in this worker respects it: a batch is a transaction, so a family rename or a
 * sibling renumbering that outgrew the ceiling has to be split, and each chunk then lands on its own.
 */
export const MAX_BATCH_STATEMENTS = 80

/**
 * The most ids one statement may name in an `IN` list.
 *
 * The ceiling that binds here is D1's bound-variable limit, which is well below SQLite's: the other
 * stores chunk an id list at ninety for exactly that reason (`tags/store.ts`, `sync/store.ts`). A
 * read that takes a whole page of ids and names every one of them in a single `IN` list crosses the
 * limit the moment the page holds a hundred rows — a task listing is `MAX_TASKS_PER_QUERY` (500)
 * rows, a completed page 200, a sweep page `TODO_TRASH_PURGE_LIMIT` 200 — and every read after that
 * fails with a 500 no retry can fix. The lists are cut into chunks that cannot reach the limit and
 * the answers are stitched back together. The chunk sits just under the ceiling rather than at it
 * because the tenant bind and any predicate binds share the same budget.
 */
export const ID_READ_BATCH = 90

/** An id list in chunks no statement can choke on. */
export function idChunks(ids: readonly string[], size = ID_READ_BATCH): string[][] {
  const chunks: string[][] = []
  for (let index = 0; index < ids.length; index += size) {
    chunks.push(ids.slice(index, index + size) as string[])
  }
  return chunks
}

/** The `IN` placeholders for one chunk, numbered after the tenant bind at `?1`. */
export function chunkMarks(chunk: readonly string[]): string {
  return chunk.map((_, index) => `?${index + 2}`).join(', ')
}

export type RewriteQueueKind = 'note-title' | 'tag-rename' | 'tag-delete' | 'property-rename' | 'property-delete' | 'property-rename' | 'property-delete'

export function rewriteQueueStatement(
  db: D1Database,
  userId: string,
  kind: RewriteQueueKind,
  sourceId: string,
  oldValue: string,
  newValue: string,
  now = Date.now(),
): D1PreparedStatement {
  return db.prepare(
    `INSERT OR REPLACE INTO rewrite_queue (user_id, kind, source_id, old_value, new_value, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
  ).bind(userId, kind, sourceId, oldValue, newValue, now)
}

export function changeStatement(
  db: D1Database,
  userId: string,
  entity: ChangeEntity,
  entityId: string,
  op: ChangeOp,
  at = Date.now(),
): D1PreparedStatement {
  return db
    .prepare(`INSERT INTO changes (user_id, entity, entity_id, op, at) VALUES (?1, ?2, ?3, ?4, ?5)`)
    .bind(userId, entity, entityId, op, at)
}

export async function recordChange(
  db: D1Database,
  userId: string,
  entity: ChangeEntity,
  entityId: string,
  op: ChangeOp,
): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO changes (user_id, entity, entity_id, op, at) VALUES (?1, ?2, ?3, ?4, ?5)
       RETURNING seq`,
    )
    .bind(userId, entity, entityId, op, Date.now())
    .first<{ seq: number }>()
  return row?.seq ?? 0
}

export async function currentCursor(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare(`SELECT MAX(seq) AS seq FROM changes WHERE user_id = ?1`)
    .bind(userId)
    .first<{ seq: number | null }>()
  return row?.seq ?? 0
}

export interface SyncDerivedOptions {
  db: D1Database
  userId: string
  noteId: string
  title: string
  content: string
  ftsEnabled: boolean

  titleChanged?: boolean

  previousTitle?: string

  expectedRev?: number

  expectedContentHash?: string
  expectedTitle?: string
  expectedUpdatedAt?: number

  deleted?: boolean
}


export function buildNoteDerivedStatements(
  opts: SyncDerivedOptions,
): { statements: D1PreparedStatement[]; tags: string[] } {
  const { db, userId, noteId, title, content, ftsEnabled } = opts
  const now = Date.now()
  const tagNames = extractTags(content)
  const links = extractWikiLinks(content)
  const tagRows = JSON.stringify(tagNames.map((name) => ({ id: newId(), name })))
  const linkRows = JSON.stringify(links.map((link) => ({ key: link.key, target: link.target })))
  const propertyRows = notePropertyRowsJson(opts.deleted ? [] : indexNoteProperties(content))
  const reminderRows = JSON.stringify(noteTaskReminderRows(content, noteId, opts.deleted))
  const statements: D1PreparedStatement[] = []
  const guarded = opts.expectedRev !== undefined ||
    opts.expectedContentHash !== undefined ||
    opts.expectedTitle !== undefined ||
    opts.expectedUpdatedAt !== undefined
  const guardValues: unknown[] = [noteId, userId]
  const checks = ['id = ?1', 'user_id = ?2']
  if (opts.expectedRev !== undefined) {
    guardValues.push(opts.expectedRev)
    checks.push(`rev = ?${guardValues.length}`)
  }
  if (opts.expectedContentHash !== undefined) {
    guardValues.push(opts.expectedContentHash)
    checks.push(`content_hash = ?${guardValues.length}`)
  }
  if (opts.expectedTitle !== undefined) {
    guardValues.push(opts.expectedTitle)
    checks.push(`title = ?${guardValues.length}`)
  }
  if (opts.expectedUpdatedAt !== undefined) {
    guardValues.push(opts.expectedUpdatedAt)
    checks.push(`updated_at = ?${guardValues.length}`)
  }
  const guard = guarded
    ? `EXISTS (SELECT 1 FROM notes WHERE ${checks.join(' AND ')})`
    : '1 = 1'
  if (!guarded) guardValues.length = 0

  const rankedTags = `WITH ranked_tags AS (
    SELECT candidate.id,
           ROW_NUMBER() OVER (
             PARTITION BY json_extract(j.value, '$.name')
             ORDER BY CASE WHEN candidate.name = json_extract(j.value, '$.name') THEN 0 ELSE 1 END,
                      candidate.created_at ASC, candidate.id ASC
           ) AS rank
      FROM json_each(?2) AS j
      JOIN tags candidate ON candidate.user_id = ?3
       AND candidate.name = json_extract(j.value, '$.name') COLLATE NOCASE
  )`

  statements.push(
    db
      .prepare(
        `UPDATE notes SET title_key = ?1
          WHERE id = ?2 AND user_id = ?3 AND title_key IS NOT ?1
            AND ${shiftSqlPlaceholders(guard, 3)}`,
      )
      .bind(normalizeLinkKey(title), noteId, userId, ...guardValues),
  )

  statements.push(
    db
      .prepare(
        `INSERT INTO tags (id, user_id, name, color, created_at)
         SELECT json_extract(j.value, '$.id'), ?1, json_extract(j.value, '$.name'), NULL, ?2
           FROM json_each(?3) AS j
           LEFT JOIN tags existing
             ON existing.user_id = ?1
            AND existing.name = json_extract(j.value, '$.name') COLLATE NOCASE
          WHERE ${shiftSqlPlaceholders(guard, 3)}
            AND existing.id IS NULL
         ON CONFLICT(user_id, name) DO NOTHING`,
      )
      .bind(userId, now, tagRows, ...guardValues),
    db
      .prepare(
        `${rankedTags}
         DELETE FROM note_tags WHERE note_id = ?1
          AND tag_id NOT IN (SELECT id FROM ranked_tags WHERE rank = 1)
          AND ${shiftSqlPlaceholders(guard, 3)}`,
      )
      .bind(noteId, tagRows, userId, ...guardValues),
    db
      .prepare(
        `${rankedTags}
         INSERT INTO note_tags (note_id, tag_id)
         SELECT ?1, id FROM ranked_tags
          WHERE rank = 1 AND ${shiftSqlPlaceholders(guard, 3)}
         ON CONFLICT DO NOTHING`,
      )
      .bind(noteId, tagRows, userId, ...guardValues),
  )

  statements.push(
    db
      .prepare(
        `DELETE FROM note_properties WHERE user_id = ?1 AND note_id = ?2
          AND ${shiftSqlPlaceholders(guard, 2)}`,
      )
      .bind(userId, noteId, ...guardValues),
    db
      .prepare(
        `INSERT INTO note_properties
          (user_id, note_id, key, key_key, ordinal, kind, is_array, value_text, value_number, value_boolean, value_date)
         SELECT ?1, ?2, json_extract(value, '$.key'), json_extract(value, '$.keyKey'),
                json_extract(value, '$.ordinal'), json_extract(value, '$.kind'), json_extract(value, '$.array'),
                json_extract(value, '$.text'), json_extract(value, '$.number'),
                json_extract(value, '$.boolean'), json_extract(value, '$.date')
           FROM json_each(?3)
          WHERE ${shiftSqlPlaceholders(guard, 3)}`,
      )
      .bind(userId, noteId, propertyRows, ...guardValues),
  )

  statements.push(
    db
      .prepare(
        `DELETE FROM note_task_reminders WHERE user_id = ?1 AND note_id = ?2
          AND id NOT IN (SELECT json_extract(value, '$.id') FROM json_each(?3))
          AND ${shiftSqlPlaceholders(guard, 3)}`,
      )
      .bind(userId, noteId, reminderRows, ...guardValues),
    db
      .prepare(
        `INSERT INTO note_task_reminders
          (user_id, id, note_id, line_number, title, due_day, completed, updated_at)
         SELECT ?1, json_extract(value, '$.id'), json_extract(value, '$.noteId'),
                json_extract(value, '$.lineNumber'), json_extract(value, '$.title'),
                json_extract(value, '$.dueDay'), json_extract(value, '$.completed'), ?3
           FROM json_each(?2)
          WHERE ${shiftSqlPlaceholders(guard, 3)}
          ON CONFLICT(user_id, id) DO UPDATE SET
            line_number = excluded.line_number,
            title = excluded.title,
            due_day = excluded.due_day,
            completed = excluded.completed,
            fired_at = CASE
              WHEN excluded.due_day <> note_task_reminders.due_day
                OR excluded.completed <> note_task_reminders.completed THEN NULL
              ELSE note_task_reminders.fired_at
            END,
            updated_at = excluded.updated_at`,
      )
      .bind(userId, reminderRows, now, ...guardValues),
  )

  statements.push(
    db
      .prepare(
        `DELETE FROM links WHERE source_note_id = ?1
          AND target_key NOT IN (SELECT json_extract(value, '$.key') FROM json_each(?2))
          AND ${shiftSqlPlaceholders(guard, 2)}`,
      )
      .bind(noteId, opts.deleted ? '[]' : linkRows, ...guardValues),
  )
  if (!opts.deleted) {
    statements.push(
      db
        .prepare(
          `INSERT INTO links (source_note_id, target_key, target_title, target_note_id, user_id)
           SELECT ?1,
                  json_extract(j.value, '$.key'),
                  json_extract(j.value, '$.target'),
                  (SELECT id FROM notes
                    WHERE user_id = ?2 AND deleted_at IS NULL
                      AND title_key = json_extract(j.value, '$.key')
                    ORDER BY created_at ASC, id ASC LIMIT 1),
                  ?2
             FROM json_each(?3) AS j
            WHERE ${shiftSqlPlaceholders(guard, 3)}
           ON CONFLICT(source_note_id, target_key) DO UPDATE SET
             target_title = excluded.target_title,
             target_note_id = excluded.target_note_id
           WHERE links.target_title IS NOT excluded.target_title
              OR links.target_note_id IS NOT excluded.target_note_id`,
        )
        .bind(noteId, userId, linkRows, ...guardValues),
    )
  }

  if (ftsEnabled) {
    const queueVersion = opts.expectedUpdatedAt ?? now
    statements.push(
      db
        .prepare(
          `INSERT INTO fts_index_queue (user_id, note_id, kind, created_at)
           SELECT ?1, ?2, ?3, ?4 WHERE ${shiftSqlPlaceholders(guard, 4)}
           ${FTS_QUEUE_CONFLICT_SQL}`,
        )
        .bind(userId, noteId, opts.deleted ? 'delete' : 'upsert', queueVersion, ...guardValues),
    )
  }

  if (opts.titleChanged === true) {
    const currentKey = normalizeLinkKey(title)
    const previousKey = normalizeLinkKey(opts.previousTitle ?? title)
    statements.push(
      db
        .prepare(
          `UPDATE links SET target_note_id = CASE
               WHEN target_key = ?3 AND target_note_id = ?4 THEN ?4
               ELSE ${LINK_TARGET_SUBQUERY}
             END
             WHERE user_id = ?1 AND target_key IN (?2, ?3)
               AND ${shiftSqlPlaceholders(guard, 4)}`,
        )
        .bind(userId, currentKey, previousKey, noteId, ...guardValues),
    )
  }

  return { statements, tags: tagNames }
}

/**
 * Renumber a reusable guard clause for a statement that already uses the first slots.
 *
 * Several write paths here take the same `rev`/`content_hash`/`title` guard and splice it after their
 * own binds, which means every `?N` in the guard has to move by the number of binds in front of it.
 * The notes routes spelled this helper out a second time, so it lives in one place now.
 */
export function shiftSqlPlaceholders(sql: string, offset: number): string {
  return sql.replace(/\?(\d+)/g, (_match, value: string) => `?${Number(value) + offset}`)
}

export async function pruneOrphanTags(db: D1Database, userId: string): Promise<void> {
  await db
    .prepare(
      `DELETE FROM tags
        WHERE user_id = ?1 AND is_manual = 0
          AND NOT EXISTS (SELECT 1 FROM note_tags WHERE tag_id = tags.id)`,
    )
    .bind(userId)
    .run()
}

export async function runBatched(
  db: D1Database,
  statements: D1PreparedStatement[],
  chunk = 40,
): Promise<void> {
  for (let i = 0; i < statements.length; i += chunk) {
    const slice = statements.slice(i, i + chunk)
    if (slice.length) await db.batch(slice)
  }
}

export const DERIVED_REBUILD_PAGE = 50

export interface DerivedRebuildPage {
  updated: number
  nextCursor: string | null
}

/**
 * Recompute the display-only columns from the note bodies, one keyset page per call.
 * `rev` and `content_hash` are matched in the guard but left alone: a rebuild is not an
 * edit, and bumping them would make every client re-download notes nobody changed.
 */
export async function rebuildDerivedFields(
  db: D1Database,
  userId: string,
  afterId: string | null,
  limit = DERIVED_REBUILD_PAGE,
): Promise<DerivedRebuildPage> {
  const page = await db
    .prepare(
      `SELECT id, content, rev, content_hash FROM notes
        WHERE user_id = ?1 AND deleted_at IS NULL AND is_encrypted = 0 AND (?3 IS NULL OR id > ?3)
        ORDER BY id ASC LIMIT ?2`,
    )
    .bind(userId, limit + 1, afterId)
    .all<{ id: string; content: string; rev: number; content_hash: string }>()
  const rows = page.results ?? []
  const batch = rows.slice(0, limit)
  const statements = batch.map((row) => {
    const { words, chars } = countText(row.content)
    return db
      .prepare(
        `UPDATE notes SET excerpt = ?1, word_count = ?2, char_count = ?3
          WHERE id = ?4 AND user_id = ?5 AND rev = ?6 AND content_hash = ?7`,
      )
      .bind(deriveExcerpt(row.content), words, chars, row.id, userId, row.rev, row.content_hash)
  })
  await runBatched(db, statements)
  return {
    updated: batch.length,
    nextCursor: rows.length > limit ? batch[batch.length - 1]?.id ?? null : null,
  }
}
