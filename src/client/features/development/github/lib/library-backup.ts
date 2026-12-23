import { z } from 'zod'
import type { GithubCollection, GithubTag, SavedGithubRepo } from '@shared/development/github/types'
import { GithubCollectionInputSchema, GithubTagInputSchema, SavedGithubRepoInputSchema } from '@shared/development/github/schemas'
import { MAX_COLLECTION_REPOS, MAX_REPO_DATA_BYTES, MAX_TAG_IDS } from '@shared/development/github/limits'
import { utf8ByteLength } from '@shared/text-utils'

export const MAX_BACKUP_BYTES = 8 * 1024 * 1024

export type LibraryImportMode = 'merge' | 'only-new' | 'replace'

export interface LibraryBackup {
  version: 1 | 2
  exportedAt: string | null
  tags: GithubTag[]
  repos: SavedGithubRepo[]
  collections: GithubCollection[]
}

export interface LibrarySnapshot {
  tags: readonly GithubTag[]
  repos: readonly SavedGithubRepo[]
  collections: readonly GithubCollection[]
}

export interface LibraryImportPlan {
  repos: SavedGithubRepo[]
  tags: GithubTag[]
  collections: GithubCollection[]
  removeRepoIds: string[]
  removeTagIds: string[]
  removeCollectionIds: string[]
}

const RepoIdSchema = z.string().regex(/^[0-9]{1,20}$/)
const TimestampSchema = z.number().int().nonnegative()

const BackupTagSchema = GithubTagInputSchema.extend({
  id: z.string().min(1).max(100),
  parentId: z.string().min(1).max(100).nullable(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
})

const BackupCollectionSchema = GithubCollectionInputSchema.extend({
  id: z.string().min(1).max(100),
  parentId: z.string().max(100).nullable(),
  repoIds: z.array(RepoIdSchema).max(MAX_COLLECTION_REPOS),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
})

const BackupRepoSchema = z.object({
  id: RepoIdSchema,
  ...SavedGithubRepoInputSchema.shape,
  tagIds: z.array(z.string().min(1).max(100)).max(MAX_TAG_IDS),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
}).superRefine((value, ctx) => {
  if (utf8ByteLength(JSON.stringify(value.data)) > MAX_REPO_DATA_BYTES) {
    ctx.addIssue({ code: 'custom', path: ['data'], message: `Repository snapshot exceeds ${MAX_REPO_DATA_BYTES} bytes` })
  }
})

const BackupSchema = z.object({
  version: z.union([z.literal(1), z.literal(2)]),
  exportedAt: z.string().max(64).optional(),
  tags: z.array(BackupTagSchema).max(1000),
  repos: z.array(BackupRepoSchema).max(5000),
  collections: z.array(BackupCollectionSchema).max(500).optional(),
})

function normalizeTags(tags: GithubTag[]): GithubTag[] {
  const ids = new Set(tags.map((tag) => tag.id))
  const normalized = tags.map((tag) => (tag.parentId && !ids.has(tag.parentId) ? { ...tag, parentId: null } : tag))
  const byId = new Map(normalized.map((tag) => [tag.id, tag]))
  const ordered: GithubTag[] = []
  const visited = new Set<string>()
  const visit = (tag: GithubTag, path: Set<string>) => {
    if (visited.has(tag.id) || path.has(tag.id)) return
    if (tag.parentId) {
      const parent = byId.get(tag.parentId)
      if (parent) visit(parent, new Set([...path, tag.id]))
    }
    visited.add(tag.id)
    ordered.push(tag)
  }
  normalized.forEach((tag) => visit(tag, new Set()))
  return ordered
}

function normalizeCollections(collections: GithubCollection[]): GithubCollection[] {
  const ids = new Set(collections.map((collection) => collection.id))
  const normalized = collections.map((collection) => (collection.parentId && !ids.has(collection.parentId) ? { ...collection, parentId: null } : collection))
  const byId = new Map(normalized.map((collection) => [collection.id, collection]))
  const ordered: GithubCollection[] = []
  const visited = new Set<string>()
  const visit = (collection: GithubCollection, path: Set<string>) => {
    if (visited.has(collection.id) || path.has(collection.id)) return
    if (collection.parentId) {
      const parent = byId.get(collection.parentId)
      if (parent) visit(parent, new Set([...path, collection.id]))
    }
    visited.add(collection.id)
    ordered.push(collection)
  }
  normalized.forEach((collection) => visit(collection, new Set()))
  return ordered
}

export function parseLibraryBackup(text: string): LibraryBackup {
  if (utf8ByteLength(text) > MAX_BACKUP_BYTES) throw new Error('backup_too_large')
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('backup_invalid_json')
  }
  const result = BackupSchema.safeParse(raw)
  if (!result.success) {
    const issue = result.error.issues[0]
    const path = issue?.path.join('.') || 'root'
    throw new Error(`backup_invalid:${path}:${issue?.message ?? 'invalid'}`)
  }
  const tags = normalizeTags(result.data.tags.map((tag) => ({ ...tag, color: tag.color, parentId: tag.parentId ?? null })))
  const collections = normalizeCollections((result.data.collections ?? []).map((collection) => ({ ...collection, parentId: collection.parentId ?? null })))
  return {
    version: result.data.version,
    exportedAt: result.data.exportedAt ?? null,
    tags,
    repos: result.data.repos.map((repo) => ({
      ...repo,
      tagIds: repo.tagIds ?? [],
      pinned: repo.pinned ?? false,
      favorited: repo.favorited ?? false,
      notes: repo.notes ?? '',
      createdAt: repo.createdAt,
      updatedAt: repo.updatedAt,
    })),
    collections,
  }
}

export function planLibraryImport(backup: LibraryBackup, existing: LibrarySnapshot, mode: LibraryImportMode): LibraryImportPlan {
  const existingRepoIds = new Set(existing.repos.map((repo) => repo.id))
  const existingNames = new Set(existing.repos.map((repo) => repo.fullName.toLowerCase()))
  const existingTagIds = new Set(existing.tags.map((tag) => tag.id))
  const existingCollectionIds = new Set(existing.collections.map((collection) => collection.id))

  const repos = mode === 'only-new'
    ? backup.repos.filter((repo) => !existingRepoIds.has(repo.id) && !existingNames.has(repo.fullName.toLowerCase()))
    : backup.repos
  const tags = mode === 'only-new'
    ? backup.tags.filter((tag) => !existingTagIds.has(tag.id))
    : backup.tags
  const collections = mode === 'only-new'
    ? backup.collections.filter((collection) => !existingCollectionIds.has(collection.id))
    : backup.collections

  const keepRepoIds = new Set(backup.repos.map((repo) => repo.id))
  const keepTagIds = new Set(backup.tags.map((tag) => tag.id))
  const keepCollectionIds = new Set(backup.collections.map((collection) => collection.id))

  return {
    repos,
    tags: normalizeTags(tags),
    collections: normalizeCollections(collections),
    removeRepoIds: mode === 'replace' ? existing.repos.filter((repo) => !keepRepoIds.has(repo.id)).map((repo) => repo.id) : [],
    removeTagIds: mode === 'replace' ? existing.tags.filter((tag) => !keepTagIds.has(tag.id)).map((tag) => tag.id) : [],
    removeCollectionIds: mode === 'replace' ? existing.collections.filter((collection) => !keepCollectionIds.has(collection.id)).map((collection) => collection.id) : [],
  }
}