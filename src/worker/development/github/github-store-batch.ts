/** Batch delete and update operations for saved GitHub entries. */
import type { GistBatchPatch, RepoBatchPatch } from '@shared/development/github/types'
import { chunkMarks, idChunks } from '../../db/writes'
import { unbindIdsStatement } from './github-store-support'
export type SavedRowTable = 'development_github_gists' | 'development_github_repos'

export async function deleteSavedRows(
  db: D1Database,
  table: SavedRowTable,
  userId: string,
  ids: readonly string[],
): Promise<number> {
  let removed = 0
  for (const chunk of idChunks(ids)) {
    const result = await db
      .prepare(`DELETE FROM ${table} WHERE user_id = ?1 AND id IN (${chunkMarks(chunk)})`)
      .bind(userId, ...chunk)
      .run()
    removed += result.meta.changes ?? 0
  }
  return removed
}

export async function deleteGists(
  db: D1Database,
  userId: string,
  ids: readonly string[],
): Promise<number> {
  return deleteSavedRows(db, 'development_github_gists', userId, ids)
}

export async function deleteRepos(
  db: D1Database,
  userId: string,
  ids: readonly string[],
): Promise<number> {
  return deleteSavedRows(db, 'development_github_repos', userId, ids)
}

export async function unbindGistTags(
  db: D1Database,
  userId: string,
  tagIds: readonly string[],
): Promise<string[]> {
  if (tagIds.length === 0) return []
  const { results } = await unbindIdsStatement(
    db, 'development_github_gists', 'tag_ids', userId, tagIds, Date.now(),
  ).all<{ id: string }>()
  return results.map((row) => row.id)
}

export async function batchUpdateSavedRows(
  db: D1Database,
  table: SavedRowTable,
  userId: string,
  ids: readonly string[],
  patch: GistBatchPatch | RepoBatchPatch,
): Promise<number> {
  const hasFlags = patch.pinned !== undefined || patch.favorited !== undefined
  const hasTags = patch.addTagIds !== undefined || patch.removeTagIds !== undefined
  if (!hasFlags && !hasTags) return 0
  const uniqueIds = Array.from(new Set(ids))
  if (uniqueIds.length === 0) return 0
  const now = Date.now()
  const statements = idChunks(uniqueIds).map((chunk) => {
    const marks = chunk.map((_, index) => `?${8 + index}`).join(', ')
    return db
      .prepare(
        `UPDATE ${table}
          SET pinned = COALESCE(?1, pinned),
              favorited = COALESCE(?2, favorited),
              tag_ids = CASE WHEN ?3 = 1 THEN COALESCE((
                SELECT json_group_array(DISTINCT merged.value) FROM (
                  SELECT value FROM json_each(tag_ids)
                    WHERE value NOT IN (SELECT value FROM json_each(?5))
                  UNION
                  SELECT value FROM json_each(?4)
                ) AS merged
              ), '[]') ELSE tag_ids END,
              updated_at = ?6
          WHERE user_id = ?7 AND id IN (${marks})
          RETURNING id`,
      )
      .bind(
        patch.pinned === undefined ? null : patch.pinned ? 1 : 0,
        patch.favorited === undefined ? null : patch.favorited ? 1 : 0,
        hasTags ? 1 : 0,
        JSON.stringify(patch.addTagIds ?? []),
        JSON.stringify(patch.removeTagIds ?? []),
        now,
        userId,
        ...chunk,
      )
  })
  const results = await db.batch(statements)
  return results.reduce((total, result) => total + (result.results?.length ?? 0), 0)
}

export async function batchUpdateGists(
  db: D1Database,
  userId: string,
  ids: readonly string[],
  patch: GistBatchPatch,
): Promise<number> {
  return batchUpdateSavedRows(db, 'development_github_gists', userId, ids, patch)
}

export async function batchUpdateRepos(
  db: D1Database,
  userId: string,
  ids: readonly string[],
  patch: RepoBatchPatch,
): Promise<number> {
  return batchUpdateSavedRows(db, 'development_github_repos', userId, ids, patch)
}
