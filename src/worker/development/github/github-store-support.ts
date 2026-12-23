/** Shared GitHub save rows, constants, mappers and id/batch helpers. */
import { GIST_PREVIEW_CHARS } from '@shared/development/github/limits'
import type { GithubCollection, GithubExportFormat, GithubTag, SavedGist, SavedGithubRepo } from '@shared/development/github/types'
import { chunkMarks, idChunks } from '../../db/writes'
export interface TagRow {
  id: string
  name: string
  color: string
  parent_id: string | null
  sort_order: number
  created_at: number
  updated_at: number
}

export interface RepoRow {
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

export interface GistRow {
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

export interface ExportRow {
  id: string
  filename: string
  format: string
  r2_key: string
  size: number
  created_at: number
}

export interface CollectionRow {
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

export const TAG_COLUMNS = 'id, name, color, parent_id, sort_order, created_at, updated_at'

export const REPO_COLUMNS = 'id, full_name, url, data_json, tag_ids, pinned, favorited, notes, created_at, updated_at'

export const GIST_COLUMNS = 'id, description, url, data_json, tag_ids, pinned, favorited, notes, created_at, updated_at'

export const GIST_SUMMARY_COLUMNS = `id, description, url, tag_ids, pinned, favorited, notes, created_at, updated_at,
  json_object(
    'id', id,
    'description', description,
    'url', url,
    'isPublic', json(CASE WHEN json_extract(data_json, '$.isPublic') THEN 'true' ELSE 'false' END),
    'owner', json_extract(data_json, '$.owner'),
    'files', CASE
      WHEN COALESCE(json_array_length(data_json, '$.files'), 0) > 0 THEN json_array(json_object(
        'filename', json_extract(data_json, '$.files[0].filename'),
        'language', json_extract(data_json, '$.files[0].language'),
        'content', CASE
          WHEN length(COALESCE(json_extract(data_json, '$.files[0].content'), '')) > ${GIST_PREVIEW_CHARS} THEN ''
          ELSE COALESCE(json_extract(data_json, '$.files[0].content'), '')
        END,
        'size', COALESCE(json_extract(data_json, '$.files[0].size'), 0),
        'preview', CASE
          WHEN length(COALESCE(json_extract(data_json, '$.files[0].content'), '')) > ${GIST_PREVIEW_CHARS}
          THEN substr(json_extract(data_json, '$.files[0].content'), 1, ${GIST_PREVIEW_CHARS})
          ELSE NULL
        END,
        'truncated', json(CASE
          WHEN length(COALESCE(json_extract(data_json, '$.files[0].content'), '')) > ${GIST_PREVIEW_CHARS} THEN 'true'
          ELSE 'false'
        END)
      ))
      ELSE '[]'
    END,
    'fileCount', COALESCE(json_array_length(data_json, '$.files'), 0),
    'createdAt', json_extract(data_json, '$.createdAt'),
    'updatedAt', json_extract(data_json, '$.updatedAt')
  ) AS data_json`

export const EXPORT_COLUMNS = 'id, filename, format, r2_key, size, created_at'

export const COLLECTION_COLUMNS = 'id, name, description, parent_id, repo_ids, created_at, updated_at'

export function readJson<T>(raw: string, fallback: T, label: string): T {
  try {
    return JSON.parse(raw) as T
  } catch (error) {
    console.warn(`[inkstone] Ignoring malformed development github ${label} JSON:`, error)
    return fallback
  }
}

export function readStringArray(raw: string, label: string): string[] {
  const value = readJson<unknown>(raw, [], label)
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
}

export function toTag(row: TagRow): GithubTag {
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

export function toRepo(row: RepoRow): SavedGithubRepo {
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

export function toGist(row: GistRow): SavedGist {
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

export function toCollection(row: CollectionRow): GithubCollection {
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

export function toExportFormat(value: string): GithubExportFormat {
  if (value === 'json' || value === 'md' || value === 'txt') return value
  console.warn(`[inkstone] Unrecognised development github export format: ${value}`)
  return 'json'
}

export function toExport(row: ExportRow): ExportRecord {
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

export function unbindIdsSql(table: string, column: string): string {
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

export type IdTable = 'development_github_tags' | 'development_github_gist_tags' | 'development_github_repos'

export async function findExistingIds(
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
