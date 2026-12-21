/** GitHub saved tag registry and gist tag bindings. */
import { MAX_TAGS } from '@shared/development/github/limits'
import type { GithubTag } from '@shared/development/github/types'
import { chunkMarks, idChunks } from '../../db/writes'
import { ApiError } from '../../lib/errors'
import { TAG_COLUMNS, toTag } from './github-store-support'
import type { TagRow, TagUpsert } from './github-store-support'
export async function listTags(db: D1Database, userId: string): Promise<GithubTag[]> {
  const { results } = await db
    .prepare(
      `SELECT ${TAG_COLUMNS} FROM development_github_tags
        WHERE user_id = ?1
        ORDER BY sort_order ASC, created_at ASC`,
    )
    .bind(userId)
    .all<TagRow>()
  return results.map(toTag)
}

export async function findTag(db: D1Database, userId: string, id: string): Promise<GithubTag | null> {
  const row = await db
    .prepare(`SELECT ${TAG_COLUMNS} FROM development_github_tags WHERE user_id = ?1 AND id = ?2`)
    .bind(userId, id)
    .first<TagRow>()
  return row ? toTag(row) : null
}

export async function countTags(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS count FROM development_github_tags WHERE user_id = ?1')
    .bind(userId)
    .first<{ count: number }>()
  return Number(row?.count ?? 0)
}

export async function upsertTag(db: D1Database, userId: string, input: TagUpsert): Promise<GithubTag> {
  const existing = await findTag(db, userId, input.id)
  const now = Date.now()
  const createdAt = existing?.createdAt ?? input.createdAt ?? now
  const result = await db
    .prepare(
      `INSERT INTO development_github_tags (user_id, id, name, color, parent_id, sort_order, created_at, updated_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
       WHERE (SELECT COUNT(*) FROM development_github_tags WHERE user_id = ?1) < ${MAX_TAGS}
          OR EXISTS (SELECT 1 FROM development_github_tags WHERE user_id = ?1 AND id = ?2)
       ON CONFLICT (user_id, id) DO UPDATE SET
         name = excluded.name,
         color = excluded.color,
         parent_id = excluded.parent_id,
         sort_order = excluded.sort_order,
         updated_at = excluded.updated_at`,
    )
    .bind(userId, input.id, input.name, input.color, input.parentId, input.sortOrder, createdAt, now)
    .run()
  if (result.meta.changes === 0) throw ApiError.badRequest(`Tags are limited to ${MAX_TAGS} per account`)
  return {
    id: input.id,
    name: input.name,
    color: input.color,
    parentId: input.parentId,
    sortOrder: input.sortOrder,
    createdAt,
    updatedAt: now,
  }
}

export async function deleteTags(db: D1Database, userId: string, ids: readonly string[]): Promise<number> {
  let removed = 0
  for (const chunk of idChunks(ids)) {
    const result = await db
      .prepare(
        `DELETE FROM development_github_tags WHERE user_id = ?1 AND id IN (${chunkMarks(chunk)})`,
      )
      .bind(userId, ...chunk)
      .run()
    removed += result.meta.changes ?? 0
  }
  return removed
}

export async function listGistTags(db: D1Database, userId: string): Promise<GithubTag[]> {
  const { results } = await db
    .prepare(
      `SELECT ${TAG_COLUMNS} FROM development_github_gist_tags
        WHERE user_id = ?1
        ORDER BY sort_order ASC, created_at ASC`,
    )
    .bind(userId)
    .all<TagRow>()
  return results.map(toTag)
}

export async function findGistTag(
  db: D1Database,
  userId: string,
  id: string,
): Promise<GithubTag | null> {
  const row = await db
    .prepare(`SELECT ${TAG_COLUMNS} FROM development_github_gist_tags WHERE user_id = ?1 AND id = ?2`)
    .bind(userId, id)
    .first<TagRow>()
  return row ? toTag(row) : null
}

export async function countGistTags(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS count FROM development_github_gist_tags WHERE user_id = ?1')
    .bind(userId)
    .first<{ count: number }>()
  return Number(row?.count ?? 0)
}

export async function upsertGistTag(
  db: D1Database,
  userId: string,
  input: TagUpsert,
): Promise<GithubTag> {
  const existing = await findGistTag(db, userId, input.id)
  const now = Date.now()
  const createdAt = existing?.createdAt ?? input.createdAt ?? now
  const result = await db
    .prepare(
      `INSERT INTO development_github_gist_tags (user_id, id, name, color, parent_id, sort_order, created_at, updated_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
       WHERE (SELECT COUNT(*) FROM development_github_gist_tags WHERE user_id = ?1) < ${MAX_TAGS}
          OR EXISTS (SELECT 1 FROM development_github_gist_tags WHERE user_id = ?1 AND id = ?2)
       ON CONFLICT (user_id, id) DO UPDATE SET
         name = excluded.name,
         color = excluded.color,
         parent_id = excluded.parent_id,
         sort_order = excluded.sort_order,
         updated_at = excluded.updated_at`,
    )
    .bind(userId, input.id, input.name, input.color, input.parentId, input.sortOrder, createdAt, now)
    .run()
  if (result.meta.changes === 0) throw ApiError.badRequest(`Gist tags are limited to ${MAX_TAGS} per account`)
  return {
    id: input.id,
    name: input.name,
    color: input.color,
    parentId: input.parentId,
    sortOrder: input.sortOrder,
    createdAt,
    updatedAt: now,
  }
}

export async function deleteGistTags(
  db: D1Database,
  userId: string,
  ids: readonly string[],
): Promise<number> {
  let removed = 0
  for (const chunk of idChunks(ids)) {
    const result = await db
      .prepare(
        `DELETE FROM development_github_gist_tags WHERE user_id = ?1 AND id IN (${chunkMarks(chunk)})`,
      )
      .bind(userId, ...chunk)
      .run()
    removed += result.meta.changes ?? 0
  }
  return removed
}
