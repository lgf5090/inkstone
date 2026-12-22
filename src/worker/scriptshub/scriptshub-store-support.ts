/** ScriptsHub store limits, row contracts and DTO mappers. */
import { languageFor } from '@shared/scriptshub/languages'
import type { ScriptFolder, ScriptPublicationSummary, ScriptSnippetSummary, ScriptTag } from '@shared/scriptshub/types'
import { ApiError } from '../lib/errors'
export const TITLE_MAX = 160

export const DESCRIPTION_MAX = 400

export const NOTES_MAX = 2000

export const SOURCE_URL_MAX = 500

export const NAME_MAX = 128

export const FILE_MAX = 32

export const FILE_CHARS_MAX = 512_000

export const TOTAL_CHARS_MAX = 1_500_000

export const TAG_NAME_MAX = 64

export const FOLDER_NAME_MAX = 64

export const MAX_REVISIONS = 100

export const MAX_BATCH = 100

export const LIST_LIMIT_MAX = 100

export const SEARCH_TOKENS_MAX = 5

export const SEARCH_TOKEN_MAX = 28

export const DAY_MS = 24 * 60 * 60 * 1000

// D1's 2,000,000-byte string and row ceilings. Keep room for JSON escaping and the revision's
// other columns so a source-character limit alone can never admit an unbindable snapshot.
export const D1_MAX_VALUE_BYTES = 2_000_000

export const D1_VALUE_HEADROOM_BYTES = 100_000

export const SNAPSHOT_MAX_BYTES = D1_MAX_VALUE_BYTES - D1_VALUE_HEADROOM_BYTES

export const textEncoder = new TextEncoder()

export function assertSnapshotFits(value: string): void {
  if (textEncoder.encode(value).byteLength > SNAPSHOT_MAX_BYTES) {
    throw ApiError.tooLarge('This snippet snapshot exceeds the D1 2 MB storage limit')
  }
}

export interface ScriptAssetRow {
  id: string
  snippet_id: string
  file_name: string
  content_type: string
  byte_size: number
  r2_key: string
  created_at: number
}

export interface SnippetRow {
  id: string
  title: string
  description: string
  folder_id: string | null
  language: string
  source_url: string
  notes: string
  is_favorite: number
  is_pinned: number
  is_deprecated: number
  copy_count: number
  download_count: number
  created_at: number
  updated_at: number
  last_used_at: number | null
  deleted_at: number | null
  rev: number
  row_version: number
  file_count?: number
  char_count?: number
  preview?: string
}

export interface FileRow {
  id: string
  name: string
  language: string
  content: string
  position: number
  updated_at: number
}

export interface TagRow {
  id: string
  name: string
  parent_id: string | null
  color: string | null
  created_at: number
  updated_at: number
  snippet_count?: number
}

export function clip(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

export function cleanTitle(value: unknown): string {
  const title = clip(value, TITLE_MAX).trim()
  if (!title) throw ApiError.badRequest('A snippet needs a title')
  return title
}

export function cleanFolderName(value: unknown): string {
  const name = clip(value, FOLDER_NAME_MAX).replace(/\s+/g, ' ').trim()
  if (!name) throw ApiError.badRequest('A folder needs a name')
  return name
}

export function cleanTagName(value: unknown): string {
  const name = clip(value, TAG_NAME_MAX).replace(/^#+/, '').replace(/\s+/g, ' ').trim()
  if (!name) throw ApiError.badRequest('A tag needs a name')
  return name
}

export function cleanColor(value: unknown): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw ApiError.badRequest('A colour must be a string')
  const color = value.trim()
  if (!color) return null
  if (!/^#[0-9a-fA-F]{3,8}$/.test(color)) throw ApiError.badRequest('A colour must be a hex value')
  return color.toLowerCase()
}

export function cleanSourceUrl(value: unknown): string {
  const url = clip(value, SOURCE_URL_MAX).trim()
  if (!url) return ''
  if (!/^https?:\/\//i.test(url)) throw ApiError.badRequest('A source URL must begin with http:// or https://')
  return url
}

export function snippetRow(row: SnippetRow): ScriptSnippetSummary {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    folderId: row.folder_id,
    language: languageFor(row.language).id,
    isFavorite: row.is_favorite === 1,
    isPinned: row.is_pinned === 1,
    isDeprecated: row.is_deprecated === 1,
    copyCount: row.copy_count,
    downloadCount: row.download_count,
    fileCount: Number(row.file_count ?? 0),
    preview: row.preview ?? '',
    charCount: Number(row.char_count ?? 0),
    tags: [],
    publications: [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastUsedAt: row.last_used_at,
    deletedAt: row.deleted_at,
  }
}

export function tagRow(row: TagRow): ScriptTag {
  return {
    id: row.id,
    name: row.name,
    parentId: row.parent_id,
    color: row.color,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    snippetCount: Number(row.snippet_count ?? 0),
  }
}

export function folderRow(row: {
  id: string
  parent_id: string | null
  name: string
  icon: string | null
  color: string | null
  position: number
  created_at: number
  updated_at: number
  snippet_count?: number
}): ScriptFolder {
  return {
    id: row.id,
    parentId: row.parent_id,
    name: row.name,
    icon: row.icon,
    color: row.color,
    position: row.position,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    snippetCount: Number(row.snippet_count ?? 0),
  }
}

export function publicationRow(row: {
  id: string
  snippet_id: string
  file_id: string
  path: string
  is_enabled: number
  visibility: string
  allow_versions: number
  token_hash: string | null
  expires_at: number | null
  short_slug: string | null
  created_at: number
  updated_at: number
  last_served_at: number | null
}): ScriptPublicationSummary {
  return {
    id: row.id,
    path: row.path,
    isEnabled: row.is_enabled === 1,
    visibility: row.visibility === 'token' ? 'token' : 'public',
    allowVersions: row.allow_versions === 1,
    hasToken: Boolean(row.token_hash),
    expiresAt: row.expires_at,
    shortSlug: row.short_slug,
    shortlinkActive: Boolean(row.short_slug)
      && row.visibility === 'public'
      && row.is_enabled === 1
      && (row.expires_at === null || row.expires_at > Date.now()),
    fileId: row.file_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastServedAt: row.last_served_at,
  }
}

export function listPagination(value: unknown, fallback: number, max?: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || (max !== undefined && value > max)) {
    throw ApiError.badRequest(max === undefined ? 'Offset must be a non-negative integer' : `Limit must be an integer between 1 and ${max}`)
  }
  if (max !== undefined && value < 1) throw ApiError.badRequest(`Limit must be an integer between 1 and ${max}`)
  return value
}

export function searchTokens(query: string | undefined): string[] {
  if (!query) return []
  const withoutQuotes = query.replace(/["']/g, ' ')
  return withoutQuotes
    .split(/\s+/)
    .map((token) => token.trim().toLowerCase().slice(0, SEARCH_TOKEN_MAX))
    .filter(Boolean)
    .slice(0, SEARCH_TOKENS_MAX)
}
