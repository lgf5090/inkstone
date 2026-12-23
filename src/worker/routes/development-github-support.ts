/** GitHub route budgets, validation schemas, and request parsing helpers. */
import { type Context } from 'hono'
import { z } from 'zod'
import { MAX_GIST_DATA_BYTES, MAX_GIST_FILES, MAX_GIST_FILENAME, MAX_GIST_FILE_BYTES, MAX_NOTES, MAX_REPO_DATA_BYTES, MAX_TAG_IDS, BOOTSTRAP_ITEMS_LIMIT, BOOTSTRAP_FIRST_PAGE, GITHUB_PAGE_SIZE } from '@shared/development/github/limits'
import type { GistItem, GithubCollection, GithubTag } from '@shared/development/github/types'
import { utf8ByteLength } from '@shared/text-utils'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { isValidId } from '../lib/id'
import { readJson } from '../lib/request'
import { createGithubBudget } from '../development/github/rate-limit'
import { effectiveGithubAccount, githubTokenForUsername } from '../development/github/accounts'
import { fetchGistDetail, isGistId } from '../development/github/github-gists'
import { collectDescendantTagIds, findMissingGistTagIds, findMissingTagIds } from '../development/github/store'
import { isValidGistFilename } from '@shared/development/github/validation'
export const searchBudget = createGithubBudget(20, 'search', 'Too many GitHub searches. Try again in a minute.')

export const anonymousSearchBudget = createGithubBudget(20, 'search-anonymous', 'Too many anonymous GitHub searches. Try again in a minute.')

export const anonymousDiscoverBudget = createGithubBudget(20, 'discover-anonymous', 'Too many anonymous GitHub discovery requests. Try again in a minute.')

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, 32)
}

/**
 * Buckets anonymous GitHub requests by trusted platform IP, falling back to
 * client hints. Never falls back to a global shared bucket.
 */
export async function anonymousBudgetKey(c: Context<AppBindings>): Promise<string> {
  const ip = c.req.header('CF-Connecting-IP')?.trim()
  const fingerprint = ip
    ? `ip:${ip}`
    : `hints:${c.req.header('user-agent') ?? ''}|${c.req.header('accept-language') ?? ''}`
  return `anon:${await sha256Hex(`github-anon:${fingerprint}`)}`
}

export const detailBudget = createGithubBudget(40, 'detail', 'Too many GitHub detail requests. Try again in a minute.')

export const listBudget = createGithubBudget(60, 'list', 'Too many GitHub list requests. Try again in a minute.')

export const writeBudget = createGithubBudget(30, 'write', 'Too many GitHub write requests. Try again in a minute.')

export const imageBudget = createGithubBudget(120, 'image', 'Too many GitHub image requests. Try again in a minute.')

export const probeBudget = createGithubBudget(20, 'probe', 'Too many mirror probes. Try again in a minute.')

export const discoverBudget = createGithubBudget(20, 'discover', 'Too many GitHub discovery requests. Try again in a minute.')

export const appCheckBudget = createGithubBudget(10, 'app-check', 'Too many update checks. Try again in a minute.')

export const SLUG_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/

export const REPO_ID_PATTERN = /^[0-9]{1,20}$/

export const SMALL_BODY_LIMIT = 64 * 1024

export const REPO_BODY_LIMIT = MAX_REPO_DATA_BYTES * 2 + SMALL_BODY_LIMIT

export const GIST_BODY_LIMIT = MAX_GIST_DATA_BYTES * 2

export const BATCH_BODY_LIMIT = 256 * 1024

export const GistFileUploadSchema = z.object({
  filename: z.string().trim().min(1).max(MAX_GIST_FILENAME),
  content: z.string().max(MAX_GIST_FILE_BYTES),
})

export const GithubGistCreateSchema = z.object({
  description: z.string().max(8000).default(''),
  isPublic: z.boolean(),
  files: z.array(GistFileUploadSchema).min(1).max(MAX_GIST_FILES),
  account: z.string().min(1).max(100).optional(),
})

export const GistFilePatchSchema = z.object({
  content: z.string().max(MAX_GIST_FILE_BYTES),
  filename: z.string().trim().min(1).max(MAX_GIST_FILENAME).optional(),
}).nullable()

export const GithubGistUpdateSchema = z
  .object({
    description: z.string().max(8000).optional(),
    files: z.record(z.string(), GistFilePatchSchema).optional(),
    account: z.string().min(1).max(100).optional(),
  })
  .refine((value) => value.description !== undefined || value.files !== undefined, {
    message: 'Provide a description or files to update',
    path: ['files'],
  })

export const SavedGistPatchSchema = z
  .object({
    description: z.string().max(8000).optional(),
    tagIds: z.array(z.string().min(1).max(100)).max(MAX_TAG_IDS).optional(),
    pinned: z.boolean().optional(),
    favorited: z.boolean().optional(),
    notes: z.string().max(MAX_NOTES).optional(),
  })
  .refine((value) => Object.values(value).some((entry) => entry !== undefined), {
    message: 'Nothing to update',
  })

export const GistSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
})

export const RepoDetailQuerySchema = z.object({
  repo: z.string().min(3).max(300),
  defaultBranch: z.string().max(200).optional(),
  parts: z.string().max(200).optional(),
})

export const BootstrapQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(BOOTSTRAP_ITEMS_LIMIT).default(BOOTSTRAP_FIRST_PAGE),
})

export const PageQuerySchema = z.object({
  after: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(GITHUB_PAGE_SIZE).default(GITHUB_PAGE_SIZE),
})

export const RepoLookupQuerySchema = z.object({
  repo: z.string().min(3).max(300),
})

export const StarredQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100).default(1),
  per_page: z.coerce.number().int().min(1).max(100).default(100),
})

export const GistDetailQuerySchema = z.object({
  gist: z.string().min(8).max(64),
  account: z.string().min(1).max(100).optional(),
})

export const GistAccountQuerySchema = z.object({
  account: z.string().min(1).max(100).optional(),
})

export function userIdOf(c: Context<AppBindings>): string {
  return c.get('userId')
}

export function githubNotFound(message: string): ApiError {
  return new ApiError(404, 'github_not_found', message)
}

export function tokenRequired(message: string): ApiError {
  return new ApiError(400, 'github_token_required', message)
}

export async function parseBody<T>(
  c: Context<AppBindings>,
  schema: z.ZodType<T>,
  limit: number,
): Promise<T> {
  const raw = await readJson<unknown>(c, limit)
  const result = schema.safeParse(raw)
  if (!result.success) {
    const issue = result.error.issues[0]
    const path = issue?.path.join('.') || 'body'
    throw ApiError.badRequest(`${path}: ${issue?.message ?? 'Invalid value'}`)
  }
  return result.data
}

export function parseQuery<T>(c: Context<AppBindings>, schema: z.ZodType<T>): T {
  const result = schema.safeParse(c.req.query())
  if (!result.success) {
    const issue = result.error.issues[0]
    const path = issue?.path.join('.') || 'query'
    throw ApiError.badRequest(`${path}: ${issue?.message ?? 'Invalid value'}`)
  }
  return result.data
}

export function slugId(c: Context<AppBindings>, name = 'id'): string {
  const value = c.req.param(name)
  if (!value || !SLUG_ID_PATTERN.test(value)) throw ApiError.badRequest(`Invalid ${name}`)
  return value
}

export function repoPathId(c: Context<AppBindings>): string {
  const value = c.req.param('id')
  if (!value || !REPO_ID_PATTERN.test(value)) throw ApiError.badRequest('Invalid repository id')
  return value
}

export function gistPathId(c: Context<AppBindings>, name = 'id'): string {
  const value = c.req.param(name)
  if (!value || !isGistId(value)) throw ApiError.badRequest('Invalid gist id')
  return value
}

export function accountPathId(c: Context<AppBindings>): string {
  const value = c.req.param('id')
  if (!value || !isValidId(value)) throw ApiError.badRequest('Invalid account id')
  return value
}

export function accountQuery(c: Context<AppBindings>): string | undefined {
  const value = c.req.query('account')?.trim()
  if (!value) return undefined
  if (!isValidId(value)) throw ApiError.badRequest('Invalid account id')
  return value
}

export function exportPathId(c: Context<AppBindings>): string {
  const value = c.req.param('id')
  if (!value || !isValidId(value)) throw ApiError.badRequest('Invalid export id')
  return value
}

export async function assertTagParent(
  tags: readonly GithubTag[],
  id: string,
  parentId: string | null,
): Promise<void> {
  if (!parentId) return
  if (parentId === id) throw ApiError.badRequest('A tag cannot be its own parent')
  if (!tags.some((tag) => tag.id === parentId)) {
    throw ApiError.badRequest('The parent tag does not exist')
  }
  if (collectDescendantTagIds(tags, id).includes(parentId)) {
    throw ApiError.badRequest('A tag cannot be nested under its own descendant')
  }
}

export async function assertCollectionParent(
  collections: readonly GithubCollection[],
  id: string,
  parentId: string | null,
): Promise<void> {
  if (!parentId) return
  if (parentId === id || collectDescendantTagIds(collections, id).includes(parentId)) {
    throw ApiError.badRequest('A collection cannot be nested under itself or its descendant')
  }
  if (!collections.some((collection) => collection.id === parentId)) {
    throw ApiError.badRequest('The parent collection does not exist')
  }
}

export function assertTagNameAvailable(
  tags: readonly GithubTag[],
  id: string,
  name: string,
  parentId: string | null,
): void {
  const normalized = name.trim().toLowerCase()
  const parent = parentId ?? null
  if (tags.some((tag) =>
    tag.id !== id
    && (tag.parentId ?? null) === parent
    && tag.name.trim().toLowerCase() === normalized)) {
    throw ApiError.badRequest('A tag with this name already exists at this level')
  }
}

export async function assertRepoTags(
  c: Context<AppBindings>,
  userId: string,
  tagIds: readonly string[],
): Promise<void> {
  const missing = await findMissingTagIds(c.env.DB, userId, tagIds)
  if (missing.length > 0) throw ApiError.badRequest('Some tags do not exist', { missing })
}

export async function assertGistTags(
  c: Context<AppBindings>,
  userId: string,
  tagIds: readonly string[],
): Promise<void> {
  const missing = await findMissingGistTagIds(c.env.DB, userId, tagIds)
  if (missing.length > 0) throw ApiError.badRequest('Some gist tags do not exist', { missing })
}

export function requireToken(token: string | null, message: string): string {
  if (!token) throw tokenRequired(message)
  return token
}

export function assertSavedGistData(gist: GistItem): void {
  if (gist.truncated || gist.files.some((file) => file.truncated)) {
    throw new ApiError(413, 'gist_truncated', 'The gist is truncated by GitHub and cannot be saved completely')
  }
  const names = new Set<string>()
  for (const file of gist.files) {
    if (file.filename === '.' || !isValidGistFilename(file.filename)) {
      throw ApiError.badRequest('A gist file name cannot contain slashes or control characters')
    }
    if (names.has(file.filename)) throw ApiError.badRequest('Gist file names must be unique')
    names.add(file.filename)
    if (utf8ByteLength(file.content) > MAX_GIST_FILE_BYTES) {
      throw ApiError.tooLarge(`A gist file is limited to ${MAX_GIST_FILE_BYTES} bytes`)
    }
  }
}

export async function resolveGistWriteToken(c: Context<AppBindings>, gistId: string, accountId?: string): Promise<string> {
  const userId = userIdOf(c)
  const account = await effectiveGithubAccount(c.env, c.env.DB, userId, accountId)
  const token = requireToken(account?.token ?? null, 'Add a GitHub account before changing gists')
  const gist = await fetchGistDetail(gistId, token)
  const owner = gist.owner?.login ?? ''
  if (accountId && owner.toLowerCase() !== account?.record.username.toLowerCase()) {
    throw githubNotFound('Gist not found for this account')
  }
  const ownerToken = owner
    ? await githubTokenForUsername(c.env, c.env.DB, userId, owner)
    : null
  if (!ownerToken) throw githubNotFound('Gist not found for this account')
  return ownerToken
}
