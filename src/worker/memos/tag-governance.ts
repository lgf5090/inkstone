import { rewriteMemoTag } from '@shared/memos/markdown'
import type { Memo, MemoTagRewriteResult } from '@shared/memos/types'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { deriveMemoFields } from './derive'
import { runStatementGroups, type RowStatementGroup } from './statement-batch'
import { parseTagList } from './store/fields'
import { BATCH_ID_CHUNK, hydrateMemos, MEMO_COLUMNS, type MemoRow } from './store/hydrate'
import type { MemoWebhookEvent } from './webhooks'

export interface MemoTagRewriteInput {
  from: unknown
  to?: unknown
  action: unknown
}

export interface MemoTagRewriteOutcome {
  result: MemoTagRewriteResult
  events: MemoWebhookEvent[]
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000)
}

function validatedTag(value: unknown, field: string): string {
  const tags = parseTagList([value], field)
  if (tags.length !== 1) throw ApiError.badRequest(`${field} must be one tag`)
  return tags[0]!
}

async function loadTaggedMemoPage(
  db: D1Database,
  userId: string,
  from: string,
  afterId: string,
): Promise<MemoRow[]> {
  const { results } = await db
    .prepare(
      `SELECT ${MEMO_COLUMNS}
         FROM memos_items i
        WHERE i.user_id = ?1 AND i.deleted_at IS NULL AND i.id > ?2
          AND EXISTS (
            SELECT 1 FROM memos_tags t
             WHERE t.memo_id = i.id
               AND (t.tag = ?3 OR substr(t.tag, 1, length(?3) + 1) = ?3 || '/')
          )
        ORDER BY i.id ASC LIMIT ?4`,
    )
    .bind(userId, afterId, from, BATCH_ID_CHUNK)
    .all<MemoRow>()
  return results
}

export async function rewriteMemoTagAcrossAccount(
  db: D1Database,
  userId: string,
  input: MemoTagRewriteInput,
): Promise<MemoTagRewriteOutcome> {
  const from = validatedTag(input.from, 'from')
  if (input.action !== 'rename' && input.action !== 'detach' && input.action !== 'delete') {
    throw ApiError.badRequest('action must be rename, detach, or delete')
  }
  const to = input.action === 'rename' ? validatedTag(input.to, 'to') : ''
  if (to === from) {
    return { result: { updated: 0, encryptedSkipped: 0, deleted: 0 }, events: [] }
  }

  const result: MemoTagRewriteResult = { updated: 0, encryptedSkipped: 0, deleted: 0 }
  const deletedMemos: Memo[] = []
  const updatedAfterRows: MemoRow[] = []
  const now = nowSeconds()
  let afterId = ''
  for (;;) {
    const rows = await loadTaggedMemoPage(db, userId, from, afterId)
    if (!rows.length) break
    afterId = rows[rows.length - 1]!.id

    if (input.action === 'delete') {
      const beforeMemos = await hydrateMemos(db, userId, rows)
      const groups: RowStatementGroup[] = rows.map((row) => ({
        updateIndex: 1,
        statements: [
          db
            .prepare(
              `UPDATE memos_items SET deleted_at = ?3
                WHERE user_id = ?1 AND parent_id = ?2 AND deleted_at IS NULL`,
            )
            .bind(userId, row.id, now),
          db
            .prepare(
              `UPDATE memos_items SET deleted_at = ?3
                WHERE user_id = ?1 AND id = ?2 AND deleted_at IS NULL`,
            )
            .bind(userId, row.id, now),
          db
            .prepare(
              `DELETE FROM memos_shares
                WHERE memo_id IN (SELECT id FROM memos_items WHERE user_id = ?1 AND (id = ?2 OR parent_id = ?2))`,
            )
            .bind(userId, row.id),
          db
            .prepare(
              `INSERT INTO memos_changes (user_id, kind, memo_id, at)
               SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM memos_items WHERE id = ?3 AND user_id = ?1)`,
            )
            .bind(userId, row.parent_id ? 'comment' : 'memo', row.id, now),
        ],
      }))
      await runStatementGroups(db, groups, (index) => {
        deletedMemos.push(beforeMemos[index]!)
        result.deleted += 1
      })
      continue
    }

    const groups: RowStatementGroup[] = []
    const afterRowsByGroup: MemoRow[] = []
    for (const row of rows) {
      const updatedAt = Math.max(now, row.updated_at + 1)
      if (row.encrypted) {
        const guardValues: unknown[] = [row.id, userId, row.rev + 1]
        const guard = (start: number): string =>
          `EXISTS (SELECT 1 FROM memos_items WHERE id = ?${start} AND user_id = ?${start + 1} AND rev = ?${start + 2} AND deleted_at IS NULL)`
        const tagStatement = to
          ? db
              .prepare(
                `UPDATE memos_tags SET tag = ?2 || substr(tag, length(?3) + 1)
                  WHERE memo_id = ?1
                    AND (tag = ?3 OR substr(tag, 1, length(?3) + 1) = ?3 || '/')
                    AND ${guard(4)}`,
              )
              .bind(row.id, to, from, ...guardValues)
          : db
              .prepare(
                `DELETE FROM memos_tags WHERE memo_id = ?1
                  AND (tag = ?2 OR substr(tag, 1, length(?2) + 1) = ?2 || '/')
                  AND ${guard(3)}`,
              )
              .bind(row.id, from, ...guardValues)
        groups.push({
          updateIndex: 0,
          statements: [
            db
              .prepare('UPDATE memos_items SET rev = rev + 1, updated_at = ?2 WHERE id = ?1 AND user_id = ?3 AND rev = ?4')
              .bind(row.id, updatedAt, userId, row.rev),
            tagStatement,
            db
              .prepare(`INSERT INTO memos_changes (user_id, kind, memo_id, at)
                         SELECT ?1, ?2, ?3, ?4 WHERE ${guard(5)}`)
              .bind(userId, row.parent_id ? 'comment' : 'memo', row.id, now, ...guardValues),
          ],
        })
        afterRowsByGroup.push({ ...row, rev: row.rev + 1, updated_at: updatedAt })
        result.encryptedSkipped += 1
        continue
      }

      const rewritten = rewriteMemoTag(row.content, from, to)
      const derived = deriveMemoFields(rewritten.content, Boolean(row.has_location))
      const guardValues: unknown[] = [row.id, userId, row.rev + 1, rewritten.content]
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
              rewritten.content,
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
            .prepare(`INSERT INTO memos_changes (user_id, kind, memo_id, at)
                      SELECT ?1, ?2, ?3, ?4 WHERE ${guard(5)}`)
            .bind(userId, row.parent_id ? 'comment' : 'memo', row.id, now, ...guardValues),
        ],
      })
      afterRowsByGroup.push({
        ...row,
        content: rewritten.content,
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
    await runStatementGroups(db, groups, (index) => {
      updatedAfterRows.push(afterRowsByGroup[index]!)
      result.updated += 1
    })
  }

  if (input.action === 'delete') {
    return {
      result,
      events: deletedMemos.map((memo) => ({ activityType: 'memos.memo.deleted', memo })),
    }
  }
  const memos = await hydrateMemos(db, userId, updatedAfterRows)
  return {
    result,
    events: memos.map((memo) => ({ activityType: 'memos.memo.updated', memo })),
  }
}