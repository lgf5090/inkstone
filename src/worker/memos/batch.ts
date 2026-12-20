import type { MemoBatchAction, MemoBatchResult } from '@shared/memos/types'
import { MAX_BATCH_STATEMENTS } from '../db/writes'
import { ApiError } from '../lib/errors'
import { isValidId, newId } from '../lib/id'
import { deriveMemoFields } from './derive'
import { spaceBelongsToUser } from './space-access'
import { parseNullableId, parseTagList } from './store/fields'
import { hydrateMemos, loadMemoRows, type MemoRow } from './store/hydrate'
import type { MemoWebhookEvent } from './webhooks'

export interface MemoBatchInput {
  ids?: unknown
  action?: unknown
  spaceId?: unknown
  tag?: unknown
}

export interface MemoBatchOutcome {
  result: MemoBatchResult
  events: MemoWebhookEvent[]
}

const BATCH_ACTIONS = ['archive', 'restore', 'trash', 'move', 'tag'] as const
const MEMO_CHANGE_KIND = `CASE WHEN parent_id IS NULL THEN 'memo' ELSE 'comment' END`

interface RowStatementGroup {
  statements: D1PreparedStatement[]
  /** Index of the UPDATE whose change count decides whether the memo was written. */
  updateIndex: number | null
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000)
}

function resultRows<T>(result: D1Result<unknown> | undefined): T[] {
  return (result?.results ?? []) as T[]
}

/** Run per-memo statement groups inside as few D1 batches as the statement ceiling allows. */
async function runStatementGroups(
  db: D1Database,
  groups: readonly RowStatementGroup[],
  onUpdated: (groupIndex: number) => void,
): Promise<void> {
  let statements: D1PreparedStatement[] = []
  let tracked: Array<{ index: number; groupIndex: number }> = []
  const flush = async () => {
    if (!statements.length) return
    const results = await db.batch(statements)
    for (const entry of tracked) {
      if (results[entry.index]?.meta.changes) onUpdated(entry.groupIndex)
    }
    statements = []
    tracked = []
  }
  for (const [groupIndex, group] of groups.entries()) {
    if (statements.length + group.statements.length > MAX_BATCH_STATEMENTS) await flush()
    const base = statements.length
    statements.push(...group.statements)
    if (group.updateIndex !== null) tracked.push({ index: base + group.updateIndex, groupIndex })
  }
  await flush()
}

function orderedExistingRows(ids: readonly string[], rowById: ReadonlyMap<string, MemoRow>): MemoRow[] {
  const rows: MemoRow[] = []
  for (const id of ids) {
    const row = rowById.get(id)
    if (row) rows.push(row)
  }
  return rows
}

export async function runMemoBatch(
  db: D1Database,
  userId: string,
  input: MemoBatchInput,
): Promise<MemoBatchOutcome> {
  if (!Array.isArray(input.ids) || input.ids.length === 0 || input.ids.length > 100) {
    throw ApiError.badRequest('ids must contain between 1 and 100 memo ids')
  }
  const ids: string[] = []
  for (const value of input.ids) {
    if (typeof value !== 'string' || !isValidId(value)) throw ApiError.badRequest('ids must contain valid memo ids')
    if (!ids.includes(value)) ids.push(value)
  }
  if (!(BATCH_ACTIONS as readonly unknown[]).includes(input.action)) {
    throw ApiError.badRequest('action must be archive, restore, trash, move, or tag')
  }
  const action = input.action as MemoBatchAction
  const spaceId = action === 'move' ? parseNullableId(input.spaceId, 'spaceId') : null
  if (action === 'move' && spaceId && !(await spaceBelongsToUser(db, userId, spaceId))) {
    throw ApiError.badRequest('The selected space does not exist')
  }
  const tag = action === 'tag' ? parseTagList([input.tag], 'tag')[0] : null
  if (action === 'tag' && !tag) throw ApiError.badRequest('tag is required')

  const rows = await loadMemoRows(db, userId, ids, action === 'restore')
  const rowById = new Map(rows.map((row) => [row.id, row]))
  const existing = orderedExistingRows(ids, rowById)
  if (!existing.length) {
    return { result: { updated: 0, failed: ids.length }, events: [] }
  }
  const now = nowSeconds()

  if (action === 'trash') {
    const targets = JSON.stringify(existing.map((row) => row.id))
    const results = await db.batch([
      db
        .prepare(
          `UPDATE memos_items SET deleted_at = ?3
            WHERE user_id = ?1 AND parent_id IN (SELECT value FROM json_each(?2)) AND deleted_at IS NULL`,
        )
        .bind(userId, targets, now),
      db
        .prepare(
          `UPDATE memos_items SET deleted_at = ?3
            WHERE user_id = ?1 AND id IN (SELECT value FROM json_each(?2)) AND deleted_at IS NULL
            RETURNING id`,
        )
        .bind(userId, targets, now),
      db
        .prepare(
          `DELETE FROM memos_shares
            WHERE memo_id IN (SELECT value FROM json_each(?1))
               OR memo_id IN (SELECT id FROM memos_items WHERE user_id = ?2 AND parent_id IN (SELECT value FROM json_each(?1)))`,
        )
        .bind(targets, userId),
      db
        .prepare(
          `INSERT INTO memos_changes (user_id, kind, memo_id, at)
           SELECT ?1, ${MEMO_CHANGE_KIND}, id, ?3 FROM memos_items
            WHERE user_id = ?1 AND id IN (SELECT value FROM json_each(?2))`,
        )
        .bind(userId, targets, now),
    ])
    const trashedIds = new Set(resultRows<{ id: string }>(results[1]).map((row) => row.id))
    const trashedRows = existing.filter((row) => trashedIds.has(row.id))
    const memos = await hydrateMemos(db, userId, trashedRows)
    return {
      result: { updated: trashedRows.length, failed: ids.length - trashedRows.length },
      events: memos.map((memo) => ({ activityType: 'memos.memo.deleted', memo })),
    }
  }

  if (action === 'restore') {
    const groups: RowStatementGroup[] = []
    const afterRows: MemoRow[] = []
    for (const row of existing) {
      const updatedAt = Math.max(now, row.updated_at + 1)
      const normal = row.deleted_at === null && row.parent_id === null ? 1 : 0
      groups.push({
        updateIndex: 0,
        statements: [
          db
            .prepare(
              `UPDATE memos_items
                  SET deleted_at = NULL,
                      state = CASE WHEN ?3 = 1 AND parent_id IS NULL THEN 'normal' ELSE state END,
                      rev = rev + 1, updated_at = ?4
                WHERE user_id = ?2 AND (id = ?1 OR parent_id = ?1)`,
            )
            .bind(row.id, userId, normal, updatedAt),
          db
            .prepare('INSERT INTO memos_changes (user_id, kind, memo_id, at) VALUES (?1, ?2, ?3, ?4)')
            .bind(userId, row.parent_id ? 'comment' : 'memo', row.id, now),
        ],
      })
      afterRows.push({
        ...row,
        deleted_at: null,
        state: normal ? 'normal' : row.state,
        rev: row.rev + 1,
        updated_at: updatedAt,
      })
    }
    const restored: MemoRow[] = []
    await runStatementGroups(db, groups, (index) => { restored.push(afterRows[index]!) })
    const memos = await hydrateMemos(db, userId, restored)
    return {
      result: { updated: restored.length, failed: ids.length - restored.length },
      events: memos.map((memo) => ({ activityType: 'memos.memo.updated', memo })),
    }
  }

  if (action === 'archive' || action === 'move') {
    const targets = JSON.stringify(existing.map((row) => row.id))
    const update = action === 'archive'
      ? db
          .prepare(
            `UPDATE memos_items SET state = 'archived', rev = rev + 1
              WHERE user_id = ?1 AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?2))
              RETURNING id`,
          )
          .bind(userId, targets)
      : db
          .prepare(
            `UPDATE memos_items
                SET space_id = ?3,
                    updated_at = CASE WHEN space_id IS ?3 THEN updated_at ELSE MAX(?4, updated_at + 1) END,
                    rev = rev + 1
              WHERE user_id = ?1 AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?2))
              RETURNING id`,
          )
          .bind(userId, targets, spaceId, now)
    const results = await db.batch([
      update,
      db
        .prepare(
          `INSERT INTO memos_changes (user_id, kind, memo_id, at)
           SELECT ?1, ${MEMO_CHANGE_KIND}, id, ?3 FROM memos_items
            WHERE user_id = ?1 AND deleted_at IS NULL AND id IN (SELECT value FROM json_each(?2))`,
        )
        .bind(userId, targets, now),
    ])
    const updatedIds = new Set(resultRows<{ id: string }>(results[0]).map((row) => row.id))
    const afterRows = existing
      .filter((row) => updatedIds.has(row.id))
      .map((row): MemoRow => action === 'archive'
        ? { ...row, state: 'archived', rev: row.rev + 1 }
        : {
            ...row,
            space_id: spaceId,
            rev: row.rev + 1,
            updated_at: row.space_id === spaceId ? row.updated_at : Math.max(now, row.updated_at + 1),
          })
    const memos = await hydrateMemos(db, userId, afterRows)
    return {
      result: { updated: afterRows.length, failed: ids.length - afterRows.length },
      events: memos.map((memo) => ({ activityType: 'memos.memo.updated', memo })),
    }
  }

  if (!tag) throw ApiError.badRequest('tag is required')
  const groups: RowStatementGroup[] = []
  const afterRowsByGroup: MemoRow[] = []
  for (const row of existing) {
    const updatedAt = Math.max(now, row.updated_at + 1)
    if (row.encrypted) {
      const guardValues: unknown[] = [row.id, userId, row.rev + 1]
      const guard = (start: number): string =>
        `EXISTS (SELECT 1 FROM memos_items WHERE id = ?${start} AND user_id = ?${start + 1} AND rev = ?${start + 2} AND deleted_at IS NULL)`
      groups.push({
        updateIndex: 0,
        statements: [
          db
            .prepare('UPDATE memos_items SET rev = rev + 1, updated_at = ?2 WHERE id = ?1 AND user_id = ?3 AND rev = ?4')
            .bind(row.id, updatedAt, userId, row.rev),
          db
            .prepare(`INSERT OR IGNORE INTO memos_tags (memo_id, tag) SELECT ?1, ?2 WHERE ${guard(3)}`)
            .bind(row.id, tag, ...guardValues),
          db
            .prepare(`INSERT INTO memos_changes (user_id, kind, memo_id, at) SELECT ?1, ?2, ?3, ?4 WHERE ${guard(5)}`)
            .bind(userId, row.parent_id ? 'comment' : 'memo', row.id, now, ...guardValues),
        ],
      })
      afterRowsByGroup.push({ ...row, rev: row.rev + 1, updated_at: updatedAt })
      continue
    }

    const content = `${row.content}\n\n#${tag}`
    const derived = deriveMemoFields(content, Boolean(row.has_location))
    const guardValues: unknown[] = [row.id, userId, row.rev + 1, content]
    const guard = (start: number): string =>
      `EXISTS (SELECT 1 FROM memos_items WHERE id = ?${start} AND user_id = ?${start + 1} AND rev = ?${start + 2} AND content = ?${start + 3} AND deleted_at IS NULL)`
    groups.push({
      updateIndex: 1,
      statements: [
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
          .bind(newId(), userId, now, row.id, row.rev),
        db
          .prepare(
            `UPDATE memos_items
                SET content = ?1, title = ?2, snippet = ?3,
                    has_link = ?4, has_code = ?5, has_task_list = ?6, has_incomplete_tasks = ?7,
                    word_count = ?8, rev = rev + 1, updated_at = ?9
              WHERE id = ?10 AND user_id = ?11 AND rev = ?12 AND content = ?13 AND deleted_at IS NULL`,
          )
          .bind(
            content,
            derived.title,
            derived.snippet,
            derived.hasLink ? 1 : 0,
            derived.hasCode ? 1 : 0,
            derived.hasTaskList ? 1 : 0,
            derived.hasIncompleteTasks ? 1 : 0,
            derived.wordCount,
            updatedAt,
            row.id,
            userId,
            row.rev,
            row.content,
          ),
        db
          .prepare(`DELETE FROM memos_tags WHERE memo_id = ?1 AND ${guard(2)}`)
          .bind(row.id, ...guardValues),
        db
          .prepare(`INSERT OR IGNORE INTO memos_tags (memo_id, tag) SELECT ?1, value FROM json_each(?2) WHERE ${guard(3)}`)
          .bind(row.id, JSON.stringify(derived.tags), ...guardValues),
        db
          .prepare(`INSERT INTO memos_changes (user_id, kind, memo_id, at) SELECT ?1, ?2, ?3, ?4 WHERE ${guard(5)}`)
          .bind(userId, row.parent_id ? 'comment' : 'memo', row.id, now, ...guardValues),
      ],
    })
    afterRowsByGroup.push({
      ...row,
      content,
      title: derived.title,
      snippet: derived.snippet,
      has_link: derived.hasLink ? 1 : 0,
      has_code: derived.hasCode ? 1 : 0,
      has_task_list: derived.hasTaskList ? 1 : 0,
      has_incomplete_tasks: derived.hasIncompleteTasks ? 1 : 0,
      word_count: derived.wordCount,
      rev: row.rev + 1,
      updated_at: updatedAt,
    })
  }
  const updatedAfterRows: MemoRow[] = []
  await runStatementGroups(db, groups, (index) => {
    updatedAfterRows.push(afterRowsByGroup[index]!)
  })
  const memos = await hydrateMemos(db, userId, updatedAfterRows)
  return {
    result: { updated: updatedAfterRows.length, failed: ids.length - updatedAfterRows.length },
    events: memos.map((memo) => ({ activityType: 'memos.memo.updated', memo })),
  }
}