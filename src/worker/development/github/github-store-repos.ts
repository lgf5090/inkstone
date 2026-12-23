/** Saved GitHub repositories and collections. */
import { MAX_COLLECTIONS, MAX_REPOS } from '@shared/development/github/limits'
import type { GithubCollection, SavedGist, SavedGithubRepo } from '@shared/development/github/types'
import { ApiError } from '../../lib/errors'
import { COLLECTION_COLUMNS, GIST_SUMMARY_COLUMNS, REPO_COLUMNS, findExistingIds, toCollection, toGist, toRepo, unbindIdsStatement } from './github-store-support'
import type { CollectionRow, CollectionUpsert, GistRow, RepoRow, RepoUpsert } from './github-store-support'
export async function listRepos(
  db: D1Database,
  userId: string,
  limit?: number,
): Promise<SavedGithubRepo[]> {
  const { results } = await db
    .prepare(
      `SELECT ${REPO_COLUMNS} FROM development_github_repos
        WHERE user_id = ?1
        ORDER BY updated_at DESC${limit === undefined ? '' : ' LIMIT ?2'}`,
    )
    .bind(...(limit === undefined ? [userId] : [userId, limit]))
    .all<RepoRow>()
  return results.map(toRepo)
}

export interface KeysetPage<T> {
  items: T[]
  nextCursor: string | null
}

export async function listReposPage(
  db: D1Database,
  userId: string,
  after: string | null,
  limit: number,
): Promise<KeysetPage<SavedGithubRepo>> {
  const { results } = await db
    .prepare(
      `SELECT ${REPO_COLUMNS} FROM development_github_repos
        WHERE user_id = ?1 AND (?2 IS NULL OR id > ?2)
        ORDER BY id ASC LIMIT ?3`,
    )
    .bind(userId, after, limit + 1)
    .all<RepoRow>()
  const rows = results.slice(0, limit)
  return { items: rows.map(toRepo), nextCursor: results.length > limit ? rows[rows.length - 1]?.id ?? null : null }
}

export async function listGistSummariesPage(
  db: D1Database,
  userId: string,
  after: string | null,
  limit: number,
): Promise<KeysetPage<SavedGist>> {
  const { results } = await db
    .prepare(
      `SELECT ${GIST_SUMMARY_COLUMNS} FROM development_github_gists
        WHERE user_id = ?1 AND (?2 IS NULL OR id > ?2)
        ORDER BY id ASC LIMIT ?3`,
    )
    .bind(userId, after, limit + 1)
    .all<GistRow>()
  const rows = results.slice(0, limit)
  return {
    items: rows.map(toGist),
    nextCursor: results.length > limit ? rows[rows.length - 1]?.id ?? null : null,
  }
}

export async function findRepo(db: D1Database, userId: string, id: string): Promise<SavedGithubRepo | null> {
  const row = await db
    .prepare(`SELECT ${REPO_COLUMNS} FROM development_github_repos WHERE user_id = ?1 AND id = ?2`)
    .bind(userId, id)
    .first<RepoRow>()
  return row ? toRepo(row) : null
}

export async function countRepos(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS count FROM development_github_repos WHERE user_id = ?1')
    .bind(userId)
    .first<{ count: number }>()
  return Number(row?.count ?? 0)
}

export async function upsertRepo(
  db: D1Database,
  userId: string,
  input: RepoUpsert,
): Promise<SavedGithubRepo> {
  const existing = await findRepo(db, userId, input.id)
  const now = Date.now()
  const createdAt = existing?.createdAt ?? input.createdAt ?? now
  const result = await db
    .prepare(
      `INSERT INTO development_github_repos
         (user_id, id, full_name, url, data_json, tag_ids, pinned, favorited, notes, created_at, updated_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11
       WHERE (SELECT COUNT(*) FROM development_github_repos WHERE user_id = ?1) < ${MAX_REPOS}
          OR EXISTS (SELECT 1 FROM development_github_repos WHERE user_id = ?1 AND id = ?2)
       ON CONFLICT (user_id, id) DO UPDATE SET
         full_name = excluded.full_name,
         url = excluded.url,
         data_json = excluded.data_json,
         tag_ids = excluded.tag_ids,
         pinned = excluded.pinned,
         favorited = excluded.favorited,
         notes = excluded.notes,
         updated_at = excluded.updated_at`,
    )
    .bind(
      userId,
      input.id,
      input.fullName,
      input.url,
      JSON.stringify(input.data),
      JSON.stringify(input.tagIds),
      input.pinned ? 1 : 0,
      input.favorited ? 1 : 0,
      input.notes ?? '',
      createdAt,
      now,
    )
    .run()
  if (result.meta.changes === 0) throw ApiError.badRequest(`Repositories are limited to ${MAX_REPOS} per account`)
  return {
    id: input.id,
    fullName: input.fullName,
    url: input.url,
    data: input.data,
    tagIds: input.tagIds,
    pinned: input.pinned,
    favorited: input.favorited,
    notes: input.notes ?? '',
    createdAt,
    updatedAt: now,
  }
}

export async function batchUpsertRepos(
  db: D1Database,
  userId: string,
  inputs: readonly (RepoUpsert & { id: string })[],
): Promise<SavedGithubRepo[]> {
  if (inputs.length === 0) return []
  const existingCount = await countRepos(db, userId)
  const existing = await findExistingIds(db, 'development_github_repos', userId, inputs.map((input) => input.id))
  const added = inputs.filter((input) => !existing.has(input.id)).length
  if (existingCount + added > MAX_REPOS) {
    throw ApiError.badRequest(`Repositories are limited to ${MAX_REPOS} per account`)
  }
  const now = Date.now()
  const saved: SavedGithubRepo[] = []
  const statements = inputs.map((input) => {
    const createdAt = input.createdAt ?? now
    saved.push({
      id: input.id,
      fullName: input.fullName,
      url: input.url,
      data: input.data,
      tagIds: input.tagIds,
      pinned: input.pinned,
      favorited: input.favorited,
      notes: input.notes ?? '',
      createdAt,
      updatedAt: now,
    })
    return db
      .prepare(
        `INSERT INTO development_github_repos
           (user_id, id, full_name, url, data_json, tag_ids, pinned, favorited, notes, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
         ON CONFLICT (user_id, id) DO UPDATE SET
           full_name = excluded.full_name,
           url = excluded.url,
           data_json = excluded.data_json,
           tag_ids = excluded.tag_ids,
           pinned = excluded.pinned,
           favorited = excluded.favorited,
           notes = excluded.notes,
           updated_at = excluded.updated_at`,
      )
      .bind(
        userId,
        input.id,
        input.fullName,
        input.url,
        JSON.stringify(input.data),
        JSON.stringify(input.tagIds),
        input.pinned ? 1 : 0,
        input.favorited ? 1 : 0,
        input.notes ?? '',
        createdAt,
        now,
      )
  })
  await db.batch(statements)
  return saved
}

export async function deleteRepo(db: D1Database, userId: string, id: string): Promise<boolean> {
  const result = await db
    .prepare('DELETE FROM development_github_repos WHERE user_id = ?1 AND id = ?2')
    .bind(userId, id)
    .run()
  return (result.meta.changes ?? 0) > 0
}

export async function listCollections(db: D1Database, userId: string): Promise<GithubCollection[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLLECTION_COLUMNS} FROM development_github_collections
        WHERE user_id = ?1
        ORDER BY created_at ASC`,
    )
    .bind(userId)
    .all<CollectionRow>()
  return results.map(toCollection)
}

export async function findCollection(
  db: D1Database,
  userId: string,
  id: string,
): Promise<GithubCollection | null> {
  const row = await db
    .prepare(`SELECT ${COLLECTION_COLUMNS} FROM development_github_collections WHERE user_id = ?1 AND id = ?2`)
    .bind(userId, id)
    .first<CollectionRow>()
  return row ? toCollection(row) : null
}

export async function countCollections(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS count FROM development_github_collections WHERE user_id = ?1')
    .bind(userId)
    .first<{ count: number }>()
  return Number(row?.count ?? 0)
}

export async function upsertCollection(
  db: D1Database,
  userId: string,
  input: CollectionUpsert,
): Promise<GithubCollection> {
  const existing = await findCollection(db, userId, input.id)
  const now = Date.now()
  const createdAt = existing?.createdAt ?? input.createdAt ?? now
  const repoIds = Array.from(new Set(input.repoIds))
  const result = await db
    .prepare(
      `INSERT INTO development_github_collections
         (user_id, id, name, description, parent_id, repo_ids, created_at, updated_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
       WHERE (SELECT COUNT(*) FROM development_github_collections WHERE user_id = ?1) < ${MAX_COLLECTIONS}
          OR EXISTS (SELECT 1 FROM development_github_collections WHERE user_id = ?1 AND id = ?2)
       ON CONFLICT (user_id, id) DO UPDATE SET
         name = excluded.name,
         description = excluded.description,
         parent_id = excluded.parent_id,
         repo_ids = excluded.repo_ids,
         updated_at = excluded.updated_at`,
    )
    .bind(
      userId,
      input.id,
      input.name,
      input.description,
      input.parentId ?? null,
      JSON.stringify(repoIds),
      createdAt,
      now,
    )
    .run()
  if (result.meta.changes === 0) throw ApiError.badRequest(`Collections are limited to ${MAX_COLLECTIONS} per account`)
  return {
    id: input.id,
    name: input.name,
    description: input.description,
    parentId: input.parentId ?? null,
    repoIds,
    createdAt,
    updatedAt: now,
  }
}

export async function deleteCollection(db: D1Database, userId: string, id: string): Promise<boolean> {
  const result = await db
    .prepare('DELETE FROM development_github_collections WHERE user_id = ?1 AND id = ?2')
    .bind(userId, id)
    .run()
  return (result.meta.changes ?? 0) > 0
}

export async function unbindReposFromCollections(
  db: D1Database,
  userId: string,
  repoIds: readonly string[],
): Promise<string[]> {
  if (repoIds.length === 0) return []
  const { results } = await unbindIdsStatement(
    db, 'development_github_collections', 'repo_ids', userId, repoIds, Date.now(),
  ).all<{ id: string }>()
  return results.map((row) => row.id)
}

export async function unbindRepoTags(
  db: D1Database,
  userId: string,
  tagIds: readonly string[],
): Promise<string[]> {
  if (tagIds.length === 0) return []
  const { results } = await unbindIdsStatement(
    db, 'development_github_repos', 'tag_ids', userId, tagIds, Date.now(),
  ).all<{ id: string }>()
  return results.map((row) => row.id)
}
