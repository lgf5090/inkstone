/** Saved GitHub gists CRUD and summaries. */
import { GIST_PREVIEW_CHARS, GIST_SEARCH_CONTENT_CHARS, MAX_GISTS, MAX_GIST_TOTAL_BYTES } from '@shared/development/github/limits'
import type { GistMetaPatch, SavedGist } from '@shared/development/github/types'
import { ApiError } from '../../lib/errors'
import { GIST_COLUMNS, GIST_SUMMARY_COLUMNS, toGist } from './github-store-support'
import type { GistRow, GistUpsert } from './github-store-support'
export async function listGists(
  db: D1Database,
  userId: string,
  limit?: number,
): Promise<SavedGist[]> {
  const { results } = await db
    .prepare(
      `SELECT ${GIST_SUMMARY_COLUMNS} FROM development_github_gists
        WHERE user_id = ?1
        ORDER BY updated_at DESC${limit === undefined ? '' : ' LIMIT ?2'}`,
    )
    .bind(...(limit === undefined ? [userId] : [userId, limit]))
    .all<GistRow>()
  return results.map(toGist)
}

export function toGistSummary(gist: SavedGist): SavedGist {
  const files = Array.isArray(gist.data.files) ? gist.data.files : []
  return {
    ...gist,
    data: {
      ...gist.data,
      files: files.map((file) => {
        if (file.content.length <= GIST_PREVIEW_CHARS) return file
        return {
          ...file,
          content: '',
          preview: file.content.slice(0, GIST_PREVIEW_CHARS),
          truncated: true,
        }
      }),
    },
  }
}

export async function listGistSummaries(
  db: D1Database,
  userId: string,
  limit?: number,
): Promise<SavedGist[]> {
  return listGists(db, userId, limit)
}

export async function searchGistIds(
  db: D1Database,
  userId: string,
  query: string,
): Promise<string[]> {
  const terms = query.trim().split(/\s+/).filter(Boolean).map((term) => `"${term.replace(/"/g, '""')}"*`).join(' AND ')
  if (!terms) return []
  const { results } = await db
    .prepare(
      `SELECT gist.id FROM development_github_gists AS gist
        JOIN development_github_gists_fts AS fts ON fts.rowid = gist.rowid
        WHERE gist.user_id = ?1 AND development_github_gists_fts MATCH ?2
        ORDER BY gist.updated_at DESC
        LIMIT ${MAX_GISTS}`,
    )
    .bind(userId, terms)
    .all<{ id: string }>()
  return results.map((row) => row.id)
}

export async function findGist(db: D1Database, userId: string, id: string): Promise<SavedGist | null> {
  const row = await db
    .prepare(`SELECT ${GIST_COLUMNS} FROM development_github_gists WHERE user_id = ?1 AND id = ?2`)
    .bind(userId, id)
    .first<GistRow>()
  return row ? toGist(row) : null
}

export async function countGists(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS count FROM development_github_gists WHERE user_id = ?1')
    .bind(userId)
    .first<{ count: number }>()
  return Number(row?.count ?? 0)
}

export function gistSearchText(description: string, data: SavedGist['data']): string {
  return [
    description,
    ...data.files.flatMap((file) => [file.filename, file.content.slice(0, GIST_SEARCH_CONTENT_CHARS)]),
  ].join('\n')
}

export async function upsertGist(
  db: D1Database,
  userId: string,
  input: GistUpsert,
): Promise<SavedGist> {
  const existing = await findGist(db, userId, input.id)
  const now = Date.now()
  const createdAt = existing?.createdAt ?? input.createdAt ?? now
  const dataJson = JSON.stringify(input.data)
  const result = await db
    .prepare(
      `INSERT INTO development_github_gists
         (user_id, id, description, url, data_json, search_text, tag_ids, pinned, favorited, notes, created_at, updated_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12
       WHERE (
         (SELECT COUNT(*) FROM development_github_gists WHERE user_id = ?1) < ${MAX_GISTS}
         OR EXISTS (SELECT 1 FROM development_github_gists WHERE user_id = ?1 AND id = ?2)
       )
       AND (
         (SELECT COALESCE(SUM(length(CAST(data_json AS BLOB))), 0) FROM development_github_gists WHERE user_id = ?1)
         - COALESCE((SELECT length(CAST(data_json AS BLOB)) FROM development_github_gists WHERE user_id = ?1 AND id = ?2), 0)
         + length(CAST(?5 AS BLOB))
       ) <= ${MAX_GIST_TOTAL_BYTES}
       ON CONFLICT (user_id, id) DO UPDATE SET
         description = excluded.description,
         url = excluded.url,
         data_json = excluded.data_json,
         search_text = excluded.search_text,
         tag_ids = excluded.tag_ids,
         pinned = excluded.pinned,
         favorited = excluded.favorited,
         notes = excluded.notes,
         updated_at = excluded.updated_at`,
    )
    .bind(
      userId,
      input.id,
      input.description,
      input.url,
      dataJson,
      gistSearchText(input.description, input.data),
      JSON.stringify(input.tagIds),
      input.pinned ? 1 : 0,
      input.favorited ? 1 : 0,
      input.notes,
      createdAt,
      now,
    )
    .run()
  if (result.meta.changes === 0) {
    if (existing) throw ApiError.tooLarge(`Saved gists are limited to ${MAX_GIST_TOTAL_BYTES / (1024 * 1024)} MB in total`)
    throw ApiError.badRequest(`Gists are limited to ${MAX_GISTS} per account`)
  }
  return {
    id: input.id,
    description: input.description,
    url: input.url,
    data: input.data,
    tagIds: input.tagIds,
    pinned: input.pinned,
    favorited: input.favorited,
    notes: input.notes,
    createdAt,
    updatedAt: now,
  }
}

export async function deleteGist(db: D1Database, userId: string, id: string): Promise<boolean> {
  const result = await db
    .prepare('DELETE FROM development_github_gists WHERE user_id = ?1 AND id = ?2')
    .bind(userId, id)
    .run()
  return (result.meta.changes ?? 0) > 0
}

export async function patchGist(
  db: D1Database,
  userId: string,
  id: string,
  patch: GistMetaPatch,
): Promise<SavedGist | null> {
  const existing = await findGist(db, userId, id)
  if (!existing) return null
  const sets: string[] = []
  const values: unknown[] = []
  if (patch.description !== undefined) {
    sets.push('description = ?', 'search_text = ?')
    values.push(patch.description, gistSearchText(patch.description, existing.data))
  }
  if (patch.tagIds !== undefined) {
    sets.push('tag_ids = ?')
    values.push(JSON.stringify(patch.tagIds))
  }
  if (patch.pinned !== undefined) {
    sets.push('pinned = ?')
    values.push(patch.pinned ? 1 : 0)
  }
  if (patch.favorited !== undefined) {
    sets.push('favorited = ?')
    values.push(patch.favorited ? 1 : 0)
  }
  if (patch.notes !== undefined) {
    sets.push('notes = ?')
    values.push(patch.notes)
  }
  if (sets.length === 0) return existing
  const now = Date.now()
  sets.push('updated_at = ?')
  values.push(now, userId, id)
  await db
    .prepare(`UPDATE development_github_gists SET ${sets.join(', ')} WHERE user_id = ? AND id = ?`)
    .bind(...values)
    .run()
  return {
    ...existing,
    description: patch.description ?? existing.description,
    tagIds: patch.tagIds ?? existing.tagIds,
    pinned: patch.pinned ?? existing.pinned,
    favorited: patch.favorited ?? existing.favorited,
    notes: patch.notes ?? existing.notes,
    updatedAt: now,
  }
}
