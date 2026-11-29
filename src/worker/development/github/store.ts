import { GIST_PREVIEW_CHARS, MAX_COLLECTIONS, MAX_EXPORTS_PER_USER, MAX_EXPORT_TOTAL_BYTES, MAX_GISTS, MAX_GIST_TOTAL_BYTES, MAX_REPOS, MAX_TAGS } from '@shared/development/github/limits'
import type {
  GistBatchPatch,
  GistMetaPatch,
  GithubCollection,
  GithubExportFormat,
  GithubTag,
  RepoBatchPatch,
  SavedGist,
  SavedGithubRepo,
} from '@shared/development/github/types'
import { chunkMarks, idChunks } from '../../db/writes'
import { ApiError } from '../../lib/errors'

interface TagRow {
  id: string
  name: string
  color: string
  parent_id: string | null
  sort_order: number
  created_at: number
  updated_at: number
}

interface RepoRow {
  id: string
  full_name: string
  url: string
  data_json: string
  tag_ids: string
  pinned: number
  favorited: number
  notes: string
  created_at: number
  updated_at: number
}

interface GistRow {
  id: string
  description: string
  url: string
  data_json: string
  tag_ids: string
  pinned: number
  favorited: number
  notes: string
  created_at: number
  updated_at: number
}

interface ExportRow {
  id: string
  filename: string
  format: string
  r2_key: string
  size: number
  created_at: number
}

interface CollectionRow {
  id: string
  name: string
  description: string
  parent_id: string | null
  repo_ids: string
  created_at: number
  updated_at: number
}

export interface ExportRecord {
  id: string
  filename: string
  format: GithubExportFormat
  r2Key: string
  size: number
  createdAt: number
}

export interface ExportInsert {
  id: string
  filename: string
  format: GithubExportFormat
  r2Key: string
  size: number
  createdAt: number
}

export interface TagUpsert {
  id: string
  name: string
  color: string
  parentId: string | null
  sortOrder: number
  createdAt?: number
}

export interface RepoUpsert {
  id: string
  fullName: string
  url: string
  data: SavedGithubRepo['data']
  tagIds: string[]
  pinned: boolean
  favorited: boolean
  notes?: string
  createdAt?: number
}

export interface GistUpsert {
  id: string
  description: string
  url: string
  data: SavedGist['data']
  tagIds: string[]
  pinned: boolean
  favorited: boolean
  notes: string
  createdAt?: number
}

export interface CollectionUpsert {
  id: string
  name: string
  description: string
  parentId?: string | null
  repoIds: string[]
  createdAt?: number
}

const TAG_COLUMNS = 'id, name, color, parent_id, sort_order, created_at, updated_at'
const REPO_COLUMNS = 'id, full_name, url, data_json, tag_ids, pinned, favorited, notes, created_at, updated_at'
const GIST_COLUMNS = 'id, description, url, data_json, tag_ids, pinned, favorited, notes, created_at, updated_at'
const GIST_SUMMARY_COLUMNS = `id, description, url, tag_ids, pinned, favorited, notes, created_at, updated_at,
  json_object(
    'id', id,
    'description', description,
    'url', url,
    'isPublic', json(CASE WHEN json_extract(data_json, '$.isPublic') THEN 'true' ELSE 'false' END),
    'owner', json_extract(data_json, '$.owner'),
    'files', COALESCE((
      SELECT json_group_array(json_object(
        'filename', json_extract(file.value, '$.filename'),
        'language', json_extract(file.value, '$.language'),
        'content', CASE
          WHEN length(json_extract(file.value, '$.content')) > ${GIST_PREVIEW_CHARS} THEN ''
          ELSE json_extract(file.value, '$.content')
        END,
        'size', COALESCE(json_extract(file.value, '$.size'), 0),
        'preview', CASE
          WHEN length(json_extract(file.value, '$.content')) > ${GIST_PREVIEW_CHARS}
          THEN substr(json_extract(file.value, '$.content'), 1, ${GIST_PREVIEW_CHARS})
          ELSE NULL
        END,
        'truncated', json(CASE
          WHEN length(json_extract(file.value, '$.content')) > ${GIST_PREVIEW_CHARS} THEN 'true'
          ELSE 'false'
        END)
      ))
      FROM json_each(data_json, '$.files') AS file
    ), '[]'),
    'fileCount', COALESCE(json_array_length(data_json, '$.files'), 0),
    'createdAt', json_extract(data_json, '$.createdAt'),
    'updatedAt', json_extract(data_json, '$.updatedAt')
  ) AS data_json`
const EXPORT_COLUMNS = 'id, filename, format, r2_key, size, created_at'
const COLLECTION_COLUMNS = 'id, name, description, parent_id, repo_ids, created_at, updated_at'

function readJson<T>(raw: string, fallback: T, label: string): T {
  try {
    return JSON.parse(raw) as T
  } catch (error) {
    console.warn(`[inkstone] Ignoring malformed development github ${label} JSON:`, error)
    return fallback
  }
}

function readStringArray(raw: string, label: string): string[] {
  const value = readJson<unknown>(raw, [], label)
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
}

function toTag(row: TagRow): GithubTag {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    parentId: row.parent_id,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function toRepo(row: RepoRow): SavedGithubRepo {
  return {
    id: row.id,
    fullName: row.full_name,
    url: row.url,
    data: readJson<SavedGithubRepo['data']>(row.data_json, {} as SavedGithubRepo['data'], 'repo snapshot'),
    tagIds: readStringArray(row.tag_ids, 'repo tag ids'),
    pinned: row.pinned === 1,
    favorited: row.favorited === 1,
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function toGist(row: GistRow): SavedGist {
  return {
    id: row.id,
    description: row.description,
    url: row.url,
    data: readJson<SavedGist['data']>(row.data_json, {} as SavedGist['data'], 'gist snapshot'),
    tagIds: readStringArray(row.tag_ids, 'gist tag ids'),
    pinned: row.pinned === 1,
    favorited: row.favorited === 1,
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function toCollection(row: CollectionRow): GithubCollection {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    parentId: row.parent_id,
    repoIds: readStringArray(row.repo_ids, 'collection repo ids'),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function toExportFormat(value: string): GithubExportFormat {
  if (value === 'json' || value === 'md' || value === 'txt') return value
  console.warn(`[inkstone] Unrecognised development github export format: ${value}`)
  return 'json'
}

function toExport(row: ExportRow): ExportRecord {
  return {
    id: row.id,
    filename: row.filename,
    format: toExportFormat(row.format),
    r2Key: row.r2_key,
    size: row.size,
    createdAt: row.created_at,
  }
}

export function collectDescendantTagIds(
  tags: readonly Pick<GithubTag, 'id' | 'parentId'>[],
  rootId: string,
): string[] {
  const result = new Set<string>([rootId])
  let changed = true
  while (changed) {
    changed = false
    for (const tag of tags) {
      if (tag.parentId && result.has(tag.parentId) && !result.has(tag.id)) {
        result.add(tag.id)
        changed = true
      }
    }
  }
  return Array.from(result)
}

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

function unbindIdsSql(table: string, column: string): string {
  return `UPDATE ${table}
    SET ${column} = COALESCE((
      SELECT json_group_array(kept.value) FROM json_each(${column}) AS kept
      WHERE kept.value NOT IN (SELECT removed.value FROM json_each(?1) AS removed)
    ), '[]'), updated_at = ?2
    WHERE user_id = ?3
      AND EXISTS (
        SELECT 1 FROM json_each(${column}) AS present
        WHERE present.value IN (SELECT removed.value FROM json_each(?1) AS removed)
      )
    RETURNING id`
}

export function unbindIdsStatement(
  db: D1Database,
  table: 'development_github_collections' | 'development_github_repos' | 'development_github_gists',
  column: 'repo_ids' | 'tag_ids',
  userId: string,
  ids: readonly string[],
  now: number,
): D1PreparedStatement {
  return db.prepare(unbindIdsSql(table, column)).bind(JSON.stringify(ids), now, userId)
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

function gistSearchText(description: string, data: SavedGist['data']): string {
  return [description, ...data.files.flatMap((file) => [file.filename, file.content])].join('\n')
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

type SavedRowTable = 'development_github_gists' | 'development_github_repos'

async function deleteSavedRows(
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

async function batchUpdateSavedRows(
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

type IdTable = 'development_github_tags' | 'development_github_gist_tags' | 'development_github_repos'

async function findExistingIds(
  db: D1Database,
  table: IdTable,
  userId: string,
  ids: readonly string[],
): Promise<Set<string>> {
  const found = new Set<string>()
  const unique = Array.from(new Set(ids))
  for (const chunk of idChunks(unique)) {
    const { results } = await db
      .prepare(`SELECT id FROM ${table} WHERE user_id = ?1 AND id IN (${chunkMarks(chunk)})`)
      .bind(userId, ...chunk)
      .all<{ id: string }>()
    for (const row of results) found.add(row.id)
  }
  return found
}

export async function findMissingTagIds(
  db: D1Database,
  userId: string,
  ids: readonly string[],
): Promise<string[]> {
  const unique = Array.from(new Set(ids))
  if (unique.length === 0) return []
  const found = await findExistingIds(db, 'development_github_tags', userId, unique)
  return unique.filter((id) => !found.has(id))
}

export async function findMissingGistTagIds(
  db: D1Database,
  userId: string,
  ids: readonly string[],
): Promise<string[]> {
  const unique = Array.from(new Set(ids))
  if (unique.length === 0) return []
  const found = await findExistingIds(db, 'development_github_gist_tags', userId, unique)
  return unique.filter((id) => !found.has(id))
}

export async function findMissingRepoIds(
  db: D1Database,
  userId: string,
  ids: readonly string[],
): Promise<string[]> {
  const unique = Array.from(new Set(ids))
  if (unique.length === 0) return []
  const found = await findExistingIds(db, 'development_github_repos', userId, unique)
  return unique.filter((id) => !found.has(id))
}

export async function listExports(db: D1Database, userId: string): Promise<ExportRecord[]> {
  const { results } = await db
    .prepare(
      `SELECT ${EXPORT_COLUMNS} FROM development_github_exports
        WHERE user_id = ?1
        ORDER BY created_at DESC`,
    )
    .bind(userId)
    .all<ExportRow>()
  return results.map(toExport)
}

export async function findExport(db: D1Database, userId: string, id: string): Promise<ExportRecord | null> {
  const row = await db
    .prepare(`SELECT ${EXPORT_COLUMNS} FROM development_github_exports WHERE user_id = ?1 AND id = ?2`)
    .bind(userId, id)
    .first<ExportRow>()
  return row ? toExport(row) : null
}

export async function insertExport(
  db: D1Database,
  userId: string,
  record: ExportInsert,
): Promise<boolean> {
  const result = await db
    .prepare(
      `INSERT INTO development_github_exports (user_id, id, filename, format, r2_key, size, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
       WHERE (SELECT COUNT(*) FROM development_github_exports WHERE user_id = ?1) < ${MAX_EXPORTS_PER_USER}
         AND (SELECT COALESCE(SUM(size), 0) FROM development_github_exports WHERE user_id = ?1) + ?6 <= ${MAX_EXPORT_TOTAL_BYTES}`,
    )
    .bind(
      userId,
      record.id,
      record.filename,
      record.format,
      record.r2Key,
      record.size,
      record.createdAt,
    )
    .run()
  return (result.meta.changes ?? 0) > 0
}

export async function deleteExport(db: D1Database, userId: string, id: string): Promise<boolean> {
  const result = await db
    .prepare('DELETE FROM development_github_exports WHERE user_id = ?1 AND id = ?2')
    .bind(userId, id)
    .run()
  return (result.meta.changes ?? 0) > 0
}

export async function listExpiredExports(
  db: D1Database,
  userId: string,
  cutoff: number,
): Promise<ExportRecord[]> {
  const { results } = await db
    .prepare(
      `SELECT ${EXPORT_COLUMNS} FROM development_github_exports
        WHERE user_id = ?1 AND created_at < ?2`,
    )
    .bind(userId, cutoff)
    .all<ExportRow>()
  return results.map(toExport)
}
