import { Hono, type Context } from 'hono'
import { z } from 'zod'
import {
  MAX_GIST_DATA_BYTES,
  MAX_GIST_FILES,
  MAX_GIST_FILENAME,
  MAX_GIST_FILE_BYTES,
  MAX_NOTES,
  MAX_REPO_DATA_BYTES,
  MAX_TAG_IDS,
  EXPORT_TTL_MS,
  BOOTSTRAP_ITEMS_LIMIT,
  BOOTSTRAP_FIRST_PAGE,
  GITHUB_PAGE_SIZE,
} from '@shared/development/github/limits'
import {
  GithubAccountTokenSchema,
  GithubAppsCheckSchema,
  GithubBatchDeleteSchema,
  GithubBatchUpdateSchema,
  GithubCollectionInputSchema,
  GithubDevProfileQuerySchema,
  GithubDiscoverQuerySchema,
  GithubExportSchema,
  GithubGistListQuerySchema,
  GithubMirrorListSchema,
  GithubMirrorProbeSchema,
  GithubSearchQuerySchema,
  GithubStoreSearchQuerySchema,
  GithubTagInputSchema,
  GithubTrackedAppInputSchema,
  SavedGistInputSchema,
  SavedGithubRepoInputSchema,
} from '@shared/development/github/schemas'
import type { GistItem, GithubCollection, GithubRepoDetailPart, GithubTag, GithubTrackedApp } from '@shared/development/github/types'
import { utf8ByteLength } from '@shared/text-utils'
import {
  MAX_GITHUB_IMAGE_URL_CHARS,
  checkGithubImageUrl,
  normalizeGithubImageUrl,
} from '@shared/development/github/image'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { contentDisposition } from '../lib/http-range'
import { isValidId, newId } from '../lib/id'
import { readJson } from '../lib/request'
import { createGithubBudget } from '../development/github/rate-limit'
import {
  deleteCollectionsAtomically,
  deleteGistTagsAtomically,
  deleteReposAtomically,
  deleteTagsAtomically,
} from '../development/github/atomic'
import { downloadReadmeImage } from '../cloudflare/catalog'
import { requireAuth } from '../middleware/auth'
import {
  addGithubAccount,
  deleteGithubAccount,
  effectiveGithubAccount,
  effectiveGithubToken,
  githubTokenForUsername,
  listAccountViews,
} from '../development/github/accounts'
import {
  createGithubGist,
  deleteGithubGist,
  fetchGistDetail,
  isGistId,
  isGithubUsername,
  listGithubGists,
  updateGithubGist,
} from '../development/github/github-gists'
import { checkAppUpdates } from '../development/github/app-updates'
import { deleteApp, listApps, recordAppCheck, upsertApp } from '../development/github/apps'
import { fetchDeveloperProfile } from '../development/github/dev-profile'
import { createTrackedLookup, discoverRepositories, searchStoreRepositories } from '../development/github/discover'
import { fetchRepoDetail, fetchRepository, fetchStarredRepos, parseRepoFullName, REPO_DETAIL_PARTS, searchRepositories } from '../development/github/github-repos'
import { assertMirrorUrl, listMirrors, probeMirrors, replaceMirrors } from '../development/github/mirrors'
import {
  assertExportStorage,
  buildGistExport,
  cleanupExpiredExports,
  deleteExportObject,
  deleteExportObjectBestEffort,
  EXPORT_CONTENT_TYPES,
  exportFileView,
  gistExportFilename,
  putGistExport,
  readExportObject,
} from '../development/github/r2'
import {
  batchUpdateGists,
  batchUpdateRepos,
  collectDescendantTagIds,
  countGists,
  countRepos,
  deleteExport,
  deleteGist,
  deleteGists,
  findCollection,
  findExport,
  findGist,
  findMissingGistTagIds,
  findMissingRepoIds,
  findMissingTagIds,
  findRepo,
  insertExport,
  listCollections,
  listExports,
  listGistSummaries,
  listGistTags,
  listGistSummariesPage,
  listRepos,
  listReposPage,
  listTags,
  patchGist,
  searchGistIds,
  toGistSummary,
  upsertCollection,
  upsertGist,
  upsertGistTag,
  upsertRepo,
  upsertTag,
} from '../development/github/store'

export const developmentGithubRoutes = new Hono<AppBindings>()

developmentGithubRoutes.use('*', requireAuth)

const searchBudget = createGithubBudget(20, 'search', 'Too many GitHub searches. Try again in a minute.')
const anonymousSearchBudget = createGithubBudget(10, 'search-anonymous', 'Too many anonymous GitHub searches. Try again in a minute.')
const anonymousDiscoverBudget = createGithubBudget(2, 'discover-anonymous', 'Too many anonymous GitHub discovery requests. Try again in a minute.')
const detailBudget = createGithubBudget(40, 'detail', 'Too many GitHub detail requests. Try again in a minute.')
const listBudget = createGithubBudget(60, 'list', 'Too many GitHub list requests. Try again in a minute.')
const writeBudget = createGithubBudget(30, 'write', 'Too many GitHub write requests. Try again in a minute.')
const imageBudget = createGithubBudget(120, 'image', 'Too many GitHub image requests. Try again in a minute.')
const probeBudget = createGithubBudget(20, 'probe', 'Too many mirror probes. Try again in a minute.')
const discoverBudget = createGithubBudget(20, 'discover', 'Too many GitHub discovery requests. Try again in a minute.')
const appCheckBudget = createGithubBudget(10, 'app-check', 'Too many update checks. Try again in a minute.')

const SLUG_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/
const REPO_ID_PATTERN = /^[0-9]{1,20}$/
const SMALL_BODY_LIMIT = 64 * 1024
const REPO_BODY_LIMIT = MAX_REPO_DATA_BYTES * 2 + SMALL_BODY_LIMIT
const GIST_BODY_LIMIT = MAX_GIST_DATA_BYTES * 2
const BATCH_BODY_LIMIT = 256 * 1024

const GistFileUploadSchema = z.object({
  filename: z.string().trim().min(1).max(MAX_GIST_FILENAME),
  content: z.string().max(MAX_GIST_FILE_BYTES),
})

const GithubGistCreateSchema = z.object({
  description: z.string().max(8000).default(''),
  isPublic: z.boolean(),
  files: z.array(GistFileUploadSchema).min(1).max(MAX_GIST_FILES),
  account: z.string().min(1).max(100).optional(),
})

const GistFilePatchSchema = z.object({
  content: z.string().max(MAX_GIST_FILE_BYTES),
  filename: z.string().trim().min(1).max(MAX_GIST_FILENAME).optional(),
}).nullable()

const GithubGistUpdateSchema = z
  .object({
    description: z.string().max(8000).optional(),
    files: z.record(z.string(), GistFilePatchSchema).optional(),
    account: z.string().min(1).max(100).optional(),
  })
  .refine((value) => value.description !== undefined || value.files !== undefined, {
    message: 'Provide a description or files to update',
    path: ['files'],
  })

const SavedGistPatchSchema = z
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

const GistSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
})

const RepoDetailQuerySchema = z.object({
  repo: z.string().min(3).max(300),
  defaultBranch: z.string().max(200).optional(),
  parts: z.string().max(200).optional(),
})

const BootstrapQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(BOOTSTRAP_ITEMS_LIMIT).default(BOOTSTRAP_FIRST_PAGE),
})

const PageQuerySchema = z.object({
  after: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(GITHUB_PAGE_SIZE).default(GITHUB_PAGE_SIZE),
})

const RepoLookupQuerySchema = z.object({
  repo: z.string().min(3).max(300),
})

const StarredQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100).default(1),
  per_page: z.coerce.number().int().min(1).max(100).default(100),
})

const GistDetailQuerySchema = z.object({
  gist: z.string().min(8).max(64),
  account: z.string().min(1).max(100).optional(),
})

function userIdOf(c: Context<AppBindings>): string {
  return c.get('userId')
}

function githubNotFound(message: string): ApiError {
  return new ApiError(404, 'github_not_found', message)
}

function tokenRequired(message: string): ApiError {
  return new ApiError(400, 'github_token_required', message)
}

async function parseBody<T>(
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

function parseQuery<T>(c: Context<AppBindings>, schema: z.ZodType<T>): T {
  const result = schema.safeParse(c.req.query())
  if (!result.success) {
    const issue = result.error.issues[0]
    const path = issue?.path.join('.') || 'query'
    throw ApiError.badRequest(`${path}: ${issue?.message ?? 'Invalid value'}`)
  }
  return result.data
}

function slugId(c: Context<AppBindings>, name = 'id'): string {
  const value = c.req.param(name)
  if (!value || !SLUG_ID_PATTERN.test(value)) throw ApiError.badRequest(`Invalid ${name}`)
  return value
}

function repoPathId(c: Context<AppBindings>): string {
  const value = c.req.param('id')
  if (!value || !REPO_ID_PATTERN.test(value)) throw ApiError.badRequest('Invalid repository id')
  return value
}

function gistPathId(c: Context<AppBindings>, name = 'id'): string {
  const value = c.req.param(name)
  if (!value || !isGistId(value)) throw ApiError.badRequest('Invalid gist id')
  return value
}

function accountPathId(c: Context<AppBindings>): string {
  const value = c.req.param('id')
  if (!value || !isValidId(value)) throw ApiError.badRequest('Invalid account id')
  return value
}

function accountQuery(c: Context<AppBindings>): string | undefined {
  const value = c.req.query('account')?.trim()
  if (!value) return undefined
  if (!isValidId(value)) throw ApiError.badRequest('Invalid account id')
  return value
}

function exportPathId(c: Context<AppBindings>): string {
  const value = c.req.param('id')
  if (!value || !isValidId(value)) throw ApiError.badRequest('Invalid export id')
  return value
}

async function assertTagParent(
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

async function assertCollectionParent(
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

function assertTagNameAvailable(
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

async function assertRepoTags(
  c: Context<AppBindings>,
  userId: string,
  tagIds: readonly string[],
): Promise<void> {
  const missing = await findMissingTagIds(c.env.DB, userId, tagIds)
  if (missing.length > 0) throw ApiError.badRequest('Some tags do not exist', { missing })
}

async function assertGistTags(
  c: Context<AppBindings>,
  userId: string,
  tagIds: readonly string[],
): Promise<void> {
  const missing = await findMissingGistTagIds(c.env.DB, userId, tagIds)
  if (missing.length > 0) throw ApiError.badRequest('Some gist tags do not exist', { missing })
}

function requireToken(token: string | null, message: string): string {
  if (!token) throw tokenRequired(message)
  return token
}

function assertSavedGistData(gist: GistItem): void {
  if (gist.truncated || gist.files.some((file) => file.truncated)) {
    throw new ApiError(413, 'gist_truncated', 'The gist is truncated by GitHub and cannot be saved completely')
  }
  const names = new Set<string>()
  for (const file of gist.files) {
    if (
      file.filename === '.' ||
      file.filename === '..' ||
      /[/\\\u0000-\u001f\u007f]/.test(file.filename)
    ) {
      throw ApiError.badRequest('A gist file name cannot contain slashes or control characters')
    }
    if (names.has(file.filename)) throw ApiError.badRequest('Gist file names must be unique')
    names.add(file.filename)
    if (utf8ByteLength(file.content) > MAX_GIST_FILE_BYTES) {
      throw ApiError.tooLarge(`A gist file is limited to ${MAX_GIST_FILE_BYTES} bytes`)
    }
  }
}

async function resolveGistWriteToken(c: Context<AppBindings>, gistId: string, accountId?: string): Promise<string> {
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

developmentGithubRoutes.get('/health', (c) => c.json({ ok: true, data: { ready: true } }))

developmentGithubRoutes.get('/image', async (c) => {
  await imageBudget.spend(c.env, userIdOf(c))
  const raw = c.req.query('url')
  if (!raw || raw.length > MAX_GITHUB_IMAGE_URL_CHARS) throw ApiError.badRequest('An image URL is required')
  const checked = checkGithubImageUrl(raw)
  if (!checked.ok) throw ApiError.badRequest(checked.reason)
  try {
    const { bytes, type } = await downloadReadmeImage(normalizeGithubImageUrl(checked.url))
    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': type,
        'Content-Disposition': 'inline',
        'Cache-Control': 'private, max-age=86400',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox; img-src 'none'; form-action 'none'; base-uri 'none'",
      },
    })
  } catch (error) {
    if (error instanceof ApiError) {
      throw new ApiError(
        error.status,
        error.status === 400 ? 'bad_request' : 'github_upstream',
        error.message,
      )
    }
    throw new ApiError(502, 'github_upstream', 'The image could not be loaded')
  }
})

developmentGithubRoutes.get('/bootstrap', async (c) => {
  const userId = userIdOf(c)
  const query = parseQuery(c, BootstrapQuerySchema)
  const [tags, repos, collections, gistTags, gists, mirrors, accounts, apps, repoCount, gistCount] = await Promise.all([
    listTags(c.env.DB, userId),
    listRepos(c.env.DB, userId, query.limit),
    listCollections(c.env.DB, userId),
    listGistTags(c.env.DB, userId),
    listGistSummaries(c.env.DB, userId, query.limit),
    listMirrors(c.env.DB, userId),
    listAccountViews(c.env.DB, userId),
    listApps(c.env.DB, userId),
    countRepos(c.env.DB, userId),
    countGists(c.env.DB, userId),
  ])
  return c.json({
    ok: true,
    data: {
      tags,
      repos,
      collections,
      gistTags,
      gists,
      mirrors,
      accounts,
      apps,
      capabilities: { exports: Boolean(c.env.FILES) },
      counts: { repos: repoCount, gists: gistCount },
      truncated: { repos: repoCount > repos.length, gists: gistCount > gists.length },
    },
  })
})

developmentGithubRoutes.get('/tags', async (c) => {
  const tags = await listTags(c.env.DB, userIdOf(c))
  return c.json({ ok: true, data: { tags } })
})

developmentGithubRoutes.put('/tags/:id', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const id = slugId(c)
  const body = await parseBody(c, GithubTagInputSchema, SMALL_BODY_LIMIT)
  const tags = await listTags(c.env.DB, userId)
  await assertTagParent(tags, id, body.parentId)
  assertTagNameAvailable(tags, id, body.name, body.parentId)
  const tag = await upsertTag(c.env.DB, userId, {
    id,
    name: body.name,
    color: body.color,
    parentId: body.parentId,
    sortOrder: body.sortOrder,
    createdAt: body.createdAt,
  })
  return c.json({ ok: true, data: { tag } })
})

developmentGithubRoutes.delete('/tags/:id', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const id = slugId(c)
  const tags = await listTags(c.env.DB, userId)
  if (!tags.some((tag) => tag.id === id)) throw githubNotFound('Tag not found')
  const removedTagIds = collectDescendantTagIds(tags, id)
  const { updatedIds } = await deleteTagsAtomically(c.env.DB, userId, removedTagIds)
  return c.json({ ok: true, data: { removedTagIds, updatedRepoIds: updatedIds } })
})

developmentGithubRoutes.get('/repos', async (c) => {
  const repos = await listRepos(c.env.DB, userIdOf(c))
  return c.json({ ok: true, data: { repos } })
})

developmentGithubRoutes.get('/repos/page', async (c) => {
  await listBudget.spend(c.env, userIdOf(c))
  const query = parseQuery(c, PageQuerySchema)
  const page = await listReposPage(c.env.DB, userIdOf(c), query.after ?? null, query.limit)
  return c.json({ ok: true, data: { repos: page.items, nextCursor: page.nextCursor } })
})

developmentGithubRoutes.put('/repos/:id', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const id = repoPathId(c)
  const body = await parseBody(c, SavedGithubRepoInputSchema, REPO_BODY_LIMIT)
  if (!parseRepoFullName(body.fullName)) {
    throw ApiError.badRequest('A repository must be named owner/name')
  }
  const tagIds = Array.from(new Set(body.tagIds))
  await assertRepoTags(c, userId, tagIds)
  const repo = await upsertRepo(c.env.DB, userId, {
    id,
    fullName: body.fullName,
    url: body.url,
    data: body.data,
    tagIds,
    pinned: body.pinned,
    favorited: body.favorited,
    notes: body.notes,
    createdAt: body.createdAt,
  })
  return c.json({ ok: true, data: { repo } })
})

developmentGithubRoutes.delete('/repos/:id', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const id = repoPathId(c)
  if (!(await findRepo(c.env.DB, userId, id))) throw githubNotFound('Repository not found')
  await deleteReposAtomically(c.env.DB, userId, [id])
  return c.json({ ok: true, data: { ok: true } })
})

developmentGithubRoutes.post('/repos/batch-delete', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const body = await parseBody(c, GithubBatchDeleteSchema, BATCH_BODY_LIMIT)
  const ids = body.ids.filter((id) => REPO_ID_PATTERN.test(id))
  if (ids.length !== body.ids.length) throw ApiError.badRequest('Invalid repository id')
  const { count } = await deleteReposAtomically(c.env.DB, userId, ids)
  return c.json({ ok: true, data: { count } })
})

developmentGithubRoutes.post('/repos/batch-update', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const body = await parseBody(c, GithubBatchUpdateSchema, BATCH_BODY_LIMIT)
  const ids = body.ids.filter((id) => REPO_ID_PATTERN.test(id))
  if (ids.length !== body.ids.length) throw ApiError.badRequest('Invalid repository id')
  const tagIds = [...(body.patch.addTagIds ?? []), ...(body.patch.removeTagIds ?? [])]
  await assertRepoTags(c, userId, tagIds)
  const count = await batchUpdateRepos(c.env.DB, userId, ids, {
    pinned: body.patch.pinned,
    favorited: body.patch.favorited,
    addTagIds: body.patch.addTagIds,
    removeTagIds: body.patch.removeTagIds,
  })
  return c.json({ ok: true, data: { count } })
})

developmentGithubRoutes.get('/collections', async (c) => {
  const collections = await listCollections(c.env.DB, userIdOf(c))
  return c.json({ ok: true, data: { collections } })
})

developmentGithubRoutes.put('/collections/:id', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const id = slugId(c)
  const body = await parseBody(c, GithubCollectionInputSchema, SMALL_BODY_LIMIT)
  const collections = await listCollections(c.env.DB, userId)
  const name = body.name.trim().toLowerCase()
  if (collections.some((collection) => collection.id !== id && collection.name.trim().toLowerCase() === name)) {
    throw ApiError.badRequest('A collection with this name already exists')
  }
  await assertCollectionParent(collections, id, body.parentId ?? null)
  const missing = await findMissingRepoIds(c.env.DB, userId, body.repoIds)
  if (missing.length > 0) throw ApiError.badRequest('Some repositories do not exist', { missing })
  const collection = await upsertCollection(c.env.DB, userId, {
    id,
    name: body.name,
    description: body.description,
    parentId: body.parentId ?? null,
    repoIds: body.repoIds,
  })
  return c.json({ ok: true, data: { collection } })
})

developmentGithubRoutes.delete('/collections/:id', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const id = slugId(c)
  if (!(await findCollection(c.env.DB, userId, id))) throw githubNotFound('Collection not found')
  const all = await listCollections(c.env.DB, userId)
  const removed = new Set<string>([id])
  let grew = true
  while (grew) {
    grew = false
    for (const collection of all) {
      if (collection.parentId && removed.has(collection.parentId) && !removed.has(collection.id)) {
        removed.add(collection.id)
        grew = true
      }
    }
  }
  const removedCount = await deleteCollectionsAtomically(c.env.DB, userId, Array.from(removed))
  return c.json({ ok: true, data: { ok: true, removed: removedCount } })
})

developmentGithubRoutes.get('/gist/tags', async (c) => {
  const tags = await listGistTags(c.env.DB, userIdOf(c))
  return c.json({ ok: true, data: { tags } })
})

developmentGithubRoutes.put('/gist/tags/:id', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const id = slugId(c)
  const body = await parseBody(c, GithubTagInputSchema, SMALL_BODY_LIMIT)
  const tags = await listGistTags(c.env.DB, userId)
  await assertTagParent(tags, id, body.parentId)
  assertTagNameAvailable(tags, id, body.name, body.parentId)
  const tag = await upsertGistTag(c.env.DB, userId, {
    id,
    name: body.name,
    color: body.color,
    parentId: body.parentId,
    sortOrder: body.sortOrder,
    createdAt: body.createdAt,
  })
  return c.json({ ok: true, data: { tag } })
})

developmentGithubRoutes.delete('/gist/tags/:id', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const id = slugId(c)
  const tags = await listGistTags(c.env.DB, userId)
  if (!tags.some((tag) => tag.id === id)) throw githubNotFound('Gist tag not found')
  const removedTagIds = collectDescendantTagIds(tags, id)
  const { updatedIds } = await deleteGistTagsAtomically(c.env.DB, userId, removedTagIds)
  return c.json({ ok: true, data: { removedTagIds, updatedGistIds: updatedIds } })
})

developmentGithubRoutes.get('/gist/gists', async (c) => {
  await listBudget.spend(c.env, userIdOf(c))
  const gists = await listGistSummaries(c.env.DB, userIdOf(c))
  return c.json({ ok: true, data: { gists } })
})

developmentGithubRoutes.get('/gist/gists/page', async (c) => {
  await listBudget.spend(c.env, userIdOf(c))
  const query = parseQuery(c, PageQuerySchema)
  const page = await listGistSummariesPage(c.env.DB, userIdOf(c), query.after ?? null, query.limit)
  return c.json({ ok: true, data: { gists: page.items, nextCursor: page.nextCursor } })
})

developmentGithubRoutes.get('/gist/gists/search', async (c) => {
  const userId = userIdOf(c)
  await listBudget.spend(c.env, userId)
  const query = parseQuery(c, GistSearchQuerySchema)
  return c.json({ ok: true, data: { ids: await searchGistIds(c.env.DB, userId, query.q) } })
})

developmentGithubRoutes.get('/gist/gists/:id', async (c) => {
  await detailBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const id = gistPathId(c)
  const gist = await findGist(c.env.DB, userId, id)
  if (!gist) throw githubNotFound('Gist not found')
  return c.json({ ok: true, data: { gist } })
})

developmentGithubRoutes.patch('/gist/gists/:id', async (c) => {
  const userId = userIdOf(c)
  await writeBudget.spend(c.env, userId)
  const id = gistPathId(c)
  const body = await parseBody(c, SavedGistPatchSchema, SMALL_BODY_LIMIT)
  if (body.tagIds) await assertGistTags(c, userId, body.tagIds)
  const gist = await patchGist(c.env.DB, userId, id, body)
  if (!gist) throw githubNotFound('Gist not found')
  return c.json({ ok: true, data: { gist: toGistSummary(gist) } })
})

developmentGithubRoutes.put('/gist/gists/:id', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const id = gistPathId(c)
  const body = await parseBody(c, SavedGistInputSchema, GIST_BODY_LIMIT)
  assertSavedGistData(body.data)
  const tagIds = Array.from(new Set(body.tagIds))
  await assertGistTags(c, userId, tagIds)
  const gist = await upsertGist(c.env.DB, userId, {
    id,
    description: body.description,
    url: body.url,
    data: body.data,
    tagIds,
    pinned: body.pinned,
    favorited: body.favorited,
    notes: body.notes,
    createdAt: body.createdAt,
  })
  return c.json({ ok: true, data: { gist } })
})

developmentGithubRoutes.delete('/gist/gists/:id', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const id = gistPathId(c)
  if (!(await findGist(c.env.DB, userId, id))) throw githubNotFound('Gist not found')
  await deleteGist(c.env.DB, userId, id)
  return c.json({ ok: true, data: { ok: true } })
})

developmentGithubRoutes.post('/gist/gists/batch-delete', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const body = await parseBody(c, GithubBatchDeleteSchema, BATCH_BODY_LIMIT)
  const ids = body.ids.filter((id) => isGistId(id))
  if (ids.length !== body.ids.length) throw ApiError.badRequest('Invalid gist id')
  const count = await deleteGists(c.env.DB, userId, ids)
  return c.json({ ok: true, data: { count } })
})

developmentGithubRoutes.post('/gist/gists/batch-update', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const body = await parseBody(c, GithubBatchUpdateSchema, BATCH_BODY_LIMIT)
  const ids = body.ids.filter((id) => isGistId(id))
  if (ids.length !== body.ids.length) throw ApiError.badRequest('Invalid gist id')
  const tagIds = [...(body.patch.addTagIds ?? []), ...(body.patch.removeTagIds ?? [])]
  await assertGistTags(c, userId, tagIds)
  const count = await batchUpdateGists(c.env.DB, userId, ids, {
    pinned: body.patch.pinned,
    favorited: body.patch.favorited,
    addTagIds: body.patch.addTagIds,
    removeTagIds: body.patch.removeTagIds,
  })
  return c.json({ ok: true, data: { count } })
})

developmentGithubRoutes.get('/mirrors', async (c) => {
  const mirrors = await listMirrors(c.env.DB, userIdOf(c))
  return c.json({ ok: true, data: { mirrors } })
})

developmentGithubRoutes.put('/mirrors', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const body = await parseBody(c, GithubMirrorListSchema, SMALL_BODY_LIMIT)
  const saved = await replaceMirrors(c.env.DB, userId, body.mirrors)
  const mirrors = saved.length > 0 ? saved : await listMirrors(c.env.DB, userId)
  return c.json({ ok: true, data: { mirrors } })
})

developmentGithubRoutes.post('/mirrors/probe', async (c) => {
  const userId = userIdOf(c)
  await probeBudget.spend(c.env, userId)
  const body = await parseBody(c, GithubMirrorProbeSchema, SMALL_BODY_LIMIT)
  for (const mirror of body.mirrors) {
    if (mirror.id !== 'github' || mirror.url.trim()) assertMirrorUrl(mirror.url)
  }
  const results = await probeMirrors(body.mirrors)
  return c.json({ ok: true, data: { results } })
})

developmentGithubRoutes.get('/accounts', async (c) => {
  const accounts = await listAccountViews(c.env.DB, userIdOf(c))
  return c.json({ ok: true, data: { accounts } })
})

developmentGithubRoutes.post('/accounts', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const body = await parseBody(c, GithubAccountTokenSchema, SMALL_BODY_LIMIT)
  const account = await addGithubAccount(c.env, c.env.DB, userIdOf(c), body.token)
  return c.json({ ok: true, data: { account } })
})

developmentGithubRoutes.delete('/accounts/:id', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const id = accountPathId(c)
  if (!(await deleteGithubAccount(c.env.DB, userId, id))) throw githubNotFound('GitHub account not found')
  return c.json({ ok: true, data: { ok: true } })
})

developmentGithubRoutes.get('/search', async (c) => {
  const userId = userIdOf(c)
  const query = parseQuery(c, GithubSearchQuerySchema)
  const token = await effectiveGithubToken(c.env, c.env.DB, userId)
  if (token) await searchBudget.spend(c.env, userId)
  else await anonymousSearchBudget.spend(c.env, 'shared')
  const result = await searchRepositories(
    {
      q: query.q,
      range: query.range,
      sort: query.sort,
      order: query.order,
      language: query.language,
      perPage: query.per_page,
      page: query.page,
    },
    token,
  )
  return c.json({ ok: true, data: result })
})

developmentGithubRoutes.get('/discover', async (c) => {
  const userId = userIdOf(c)
  const query = parseQuery(c, GithubDiscoverQuerySchema)
  const account = await effectiveGithubAccount(c.env, c.env.DB, userId)
  const token = account?.token ?? null
  if (token) await discoverBudget.spend(c.env, userId)
  else await anonymousDiscoverBudget.spend(c.env, 'shared')
  const identity = {
    userId,
    accountId: account?.record.id ?? null,
    accountUpdatedAt: account?.record.updatedAt ?? 0,
  }
  const tracked = createTrackedLookup(await listApps(c.env.DB, userId))
  const result = await discoverRepositories(
    {
      chart: query.chart,
      platform: query.platform,
      topic: query.topic,
      category: query.category,
      query: query.q,
      language: query.language,
      updated: query.updated,
      tracked: query.tracked,
      installerOnly: query.installer === '1',
      updateStatus: query.update_status,
      sort: query.sort,
      order: query.order,
      page: query.page,
      perPage: query.per_page,
    },
    token,
    tracked,
    identity,
  )
  return c.json({ ok: true, data: result })
})

developmentGithubRoutes.get('/search/store', async (c) => {
  const userId = userIdOf(c)
  const query = parseQuery(c, GithubStoreSearchQuerySchema)
  const account = await effectiveGithubAccount(c.env, c.env.DB, userId)
  const token = account?.token ?? null
  if (token) await searchBudget.spend(c.env, userId)
  else await anonymousSearchBudget.spend(c.env, 'shared')
  const identity = {
    userId,
    accountId: account?.record.id ?? null,
    accountUpdatedAt: account?.record.updatedAt ?? 0,
  }
  const tracked = createTrackedLookup(await listApps(c.env.DB, userId))
  const result = await searchStoreRepositories(
    {
      q: query.q,
      platform: query.platform,
      topic: query.topic,
      category: query.category,
      sort: query.sort,
      order: query.order,
      page: query.page,
      perPage: query.per_page,
      language: query.language,
      updated: query.updated,
      tracked: query.tracked,
      installerOnly: query.installer === '1',
      updateStatus: query.update_status,
    },
    token,
    tracked,
    identity,
  )
  return c.json({ ok: true, data: result })
})

developmentGithubRoutes.get('/dev-profile', async (c) => {
  const userId = userIdOf(c)
  await detailBudget.spend(c.env, userId)
  const query = parseQuery(c, GithubDevProfileQuerySchema)
  const token = await effectiveGithubToken(c.env, c.env.DB, userId)
  return c.json({ ok: true, data: { profile: await fetchDeveloperProfile(query.login, token) } })
})

developmentGithubRoutes.get('/apps', async (c) => {
  const apps = await listApps(c.env.DB, userIdOf(c))
  return c.json({ ok: true, data: { apps } })
})

developmentGithubRoutes.put('/apps/:id', async (c) => {
  const userId = userIdOf(c)
  await writeBudget.spend(c.env, userId)
  const id = slugId(c)
  const body = await parseBody(c, GithubTrackedAppInputSchema, SMALL_BODY_LIMIT)
  if (id !== `${body.repoId}-${body.platform}`) {
    throw ApiError.badRequest('A tracked app id must combine its repository id and platform')
  }
  const app = await upsertApp(c.env.DB, userId, {
    id,
    repoId: body.repoId,
    fullName: body.fullName,
    repoUrl: body.repoUrl,
    ownerAvatarUrl: body.ownerAvatarUrl,
    platform: body.platform,
    assetPattern: body.assetPattern,
    installedTag: body.installedTag,
    installedAt: body.installedAt,
    updateCheckEnabled: body.updateCheckEnabled,
    skippedTag: body.skippedTag,
  })
  return c.json({ ok: true, data: { app } })
})

developmentGithubRoutes.delete('/apps/:id', async (c) => {
  const userId = userIdOf(c)
  await writeBudget.spend(c.env, userId)
  const id = slugId(c)
  if (!(await deleteApp(c.env.DB, userId, id))) throw githubNotFound('Tracked app not found')
  return c.json({ ok: true, data: { ok: true } })
})

developmentGithubRoutes.post('/apps/check', async (c) => {
  const userId = userIdOf(c)
  await appCheckBudget.spend(c.env, userId)
  const body = await parseBody(c, GithubAppsCheckSchema, SMALL_BODY_LIMIT)
  const token = requireToken(
    await effectiveGithubToken(c.env, c.env.DB, userId),
    'Add a GitHub account before checking updates',
  )
  const tracked = await listApps(c.env.DB, userId)
  const byId = new Map(tracked.map((app) => [app.id, app]))
  const targets = body.ids.flatMap((id) => {
    const app = byId.get(id)
    return app ? [app] : []
  })
  if (targets.length === 0) throw githubNotFound('Tracked app not found')
  const outcomes = await checkAppUpdates(targets, token)
  const apps: GithubTrackedApp[] = []
  const failed: { id: string; message: string }[] = []
  for (const outcome of outcomes) {
    if (!outcome.patch) {
      failed.push({ id: outcome.id, message: outcome.error?.message ?? 'The update check failed' })
      continue
    }
    const updated = await recordAppCheck(c.env.DB, userId, outcome.id, outcome.patch)
    if (updated) apps.push(updated)
    else failed.push({ id: outcome.id, message: 'The tracked app disappeared while checking' })
  }
  return c.json({ ok: true, data: { apps, checked: apps.length, failed } })
})

developmentGithubRoutes.get('/starred', async (c) => {
  const userId = userIdOf(c)
  await listBudget.spend(c.env, userId)
  const query = parseQuery(c, StarredQuerySchema)
  const token = requireToken(
    await effectiveGithubToken(c.env, c.env.DB, userId),
    'Add a GitHub account before syncing starred repositories',
  )
  return c.json({ ok: true, data: await fetchStarredRepos(query.page, query.per_page, token) })
})
developmentGithubRoutes.get('/repo-lookup', async (c) => {
  const userId = userIdOf(c)
  await detailBudget.spend(c.env, userId)
  const query = parseQuery(c, RepoLookupQuerySchema)
  if (!parseRepoFullName(query.repo)) throw ApiError.badRequest('A repository must be named owner/name')
  const token = await effectiveGithubToken(c.env, c.env.DB, userId)
  return c.json({ ok: true, data: { repo: await fetchRepository(query.repo, token) } })
})

developmentGithubRoutes.get('/repo-detail', async (c) => {
  const userId = userIdOf(c)
  await detailBudget.spend(c.env, userId)
  const query = parseQuery(c, RepoDetailQuerySchema)
  if (!parseRepoFullName(query.repo)) throw ApiError.badRequest('A repository must be named owner/name')
  const requestedParts = query.parts
    ? query.parts.split(',').map((part) => part.trim()).filter(Boolean)
    : undefined
  if (requestedParts && (requestedParts.length === 0
    || requestedParts.some((part) => !REPO_DETAIL_PARTS.includes(part as GithubRepoDetailPart)))) {
    throw ApiError.badRequest('Unknown repository detail part')
  }
  const defaultBranch = query.defaultBranch?.trim() || undefined
  const token = await effectiveGithubToken(c.env, c.env.DB, userId)
  const detail = await fetchRepoDetail(
    query.repo,
    defaultBranch,
    token,
    requestedParts as GithubRepoDetailPart[] | undefined,
  )
  return c.json({ ok: true, data: detail })
})

developmentGithubRoutes.get('/gist/detail', async (c) => {
  const userId = userIdOf(c)
  await detailBudget.spend(c.env, userId)
  const query = parseQuery(c, GistDetailQuerySchema)
  if (!isGistId(query.gist)) throw ApiError.badRequest('Invalid gist id')
  const token = await effectiveGithubToken(c.env, c.env.DB, userId, query.account)
  const gist = await fetchGistDetail(query.gist, token)
  return c.json({ ok: true, data: gist })
})

developmentGithubRoutes.get('/gist/public', async (c) => {
  const userId = userIdOf(c)
  await listBudget.spend(c.env, userId)
  const query = parseQuery(c, GithubGistListQuerySchema)
  const token = await effectiveGithubToken(c.env, c.env.DB, userId)
  const result = await listGithubGists('public', {
    page: query.page,
    perPage: query.per_page,
    token,
  })
  return c.json({ ok: true, data: result })
})

developmentGithubRoutes.get('/gist/mine', async (c) => {
  const userId = userIdOf(c)
  await listBudget.spend(c.env, userId)
  const query = parseQuery(c, GithubGistListQuerySchema)
  const token = requireToken(
    await effectiveGithubToken(c.env, c.env.DB, userId, query.account),
    'Add a GitHub account before viewing your gists',
  )
  const result = await listGithubGists('mine', {
    page: query.page,
    perPage: query.per_page,
    token,
  })
  return c.json({ ok: true, data: result })
})

developmentGithubRoutes.get('/gist/users/:username/gists', async (c) => {
  const userId = userIdOf(c)
  await listBudget.spend(c.env, userId)
  const username = c.req.param('username')
  if (!username || !isGithubUsername(username)) throw ApiError.badRequest('Invalid GitHub username')
  const query = parseQuery(c, GithubGistListQuerySchema)
  const accountToken = await githubTokenForUsername(c.env, c.env.DB, userId, username)
  const rateToken = accountToken ?? (await effectiveGithubToken(c.env, c.env.DB, userId))
  const result = await listGithubGists('user', {
    page: query.page,
    perPage: query.per_page,
    username,
    token: accountToken,
    fallbackToken: rateToken,
  })
  return c.json({ ok: true, data: result })
})

developmentGithubRoutes.post('/gist/github-gists', async (c) => {
  const userId = userIdOf(c)
  await writeBudget.spend(c.env, userId)
  const body = await parseBody(c, GithubGistCreateSchema, GIST_BODY_LIMIT)
  const token = requireToken(
    await effectiveGithubToken(c.env, c.env.DB, userId, body.account),
    'Add a GitHub account before creating gists',
  )
  const gist = await createGithubGist(
    { description: body.description, isPublic: body.isPublic, files: body.files },
    token,
  )
  return c.json({ ok: true, data: { gist } })
})

developmentGithubRoutes.get('/gist/github-gists/:id', async (c) => {
  await detailBudget.spend(c.env, userIdOf(c))
  const id = gistPathId(c)
  const token = requireToken(
    await effectiveGithubToken(c.env, c.env.DB, userIdOf(c), accountQuery(c)),
    'Add a GitHub account before changing gists',
  )
  const gist = await fetchGistDetail(id, token)
  return c.json({ ok: true, data: { gist } })
})

developmentGithubRoutes.patch('/gist/github-gists/:id', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const id = gistPathId(c)
  const body = await parseBody(c, GithubGistUpdateSchema, GIST_BODY_LIMIT)
  const token = await resolveGistWriteToken(c, id, body.account)
  const gist = await updateGithubGist(id, { description: body.description, files: body.files }, token)
  return c.json({ ok: true, data: { gist } })
})

developmentGithubRoutes.delete('/gist/github-gists/:id', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const id = gistPathId(c)
  const token = await resolveGistWriteToken(c, id, accountQuery(c))
  await deleteGithubGist(id, token)
  return c.json({ ok: true, data: { ok: true } })
})

developmentGithubRoutes.post('/gists/:id/exports', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const id = gistPathId(c)
  const body = await parseBody(c, GithubExportSchema, SMALL_BODY_LIMIT)
  assertExportStorage(c.env)
  await cleanupExpiredExports(c.env, c.env.DB, userId)
  const gist = await findGist(c.env.DB, userId, id)
  if (!gist) throw githubNotFound('Gist not found')
  const tags = await listGistTags(c.env.DB, userId)
  const exportId = newId()
  const createdAt = Date.now()
  const filename = gistExportFilename(gist.id, body.format)
  const content = buildGistExport(body.format, {
    gist,
    tags: tags.filter((tag) => gist.tagIds.includes(tag.id)),
  })
  const written = await putGistExport(c.env, {
    userId,
    exportId,
    format: body.format,
    content,
  })
  let inserted = false
  try {
    inserted = await insertExport(c.env.DB, userId, {
      id: exportId,
      filename,
      format: body.format,
      r2Key: written.key,
      size: written.size,
      createdAt,
    })
  } catch (error) {
    await deleteExportObjectBestEffort(c.env, written.key)
    throw error
  }
  if (!inserted) {
    await deleteExportObjectBestEffort(c.env, written.key)
    throw new ApiError(429, 'too_many_attempts', 'Export storage quota reached')
  }
  return c.json({
    ok: true,
    data: { export: exportFileView(exportId, filename, body.format, written.size, createdAt) },
  })
})

developmentGithubRoutes.get('/exports', async (c) => {
  const userId = userIdOf(c)
  assertExportStorage(c.env)
  await cleanupExpiredExports(c.env, c.env.DB, userId)
  const exports = await listExports(c.env.DB, userId)
  return c.json({
    ok: true,
    data: {
      exports: exports.map((record) =>
        exportFileView(record.id, record.filename, record.format, record.size, record.createdAt),
      ),
    },
  })
})

developmentGithubRoutes.get('/exports/:id', async (c) => {
  const userId = userIdOf(c)
  const id = exportPathId(c)
  assertExportStorage(c.env)
  const record = await findExport(c.env.DB, userId, id)
  if (!record) throw githubNotFound('Export not found')
  if (record.createdAt + EXPORT_TTL_MS < Date.now()) {
    await deleteExportObject(c.env, record.r2Key)
    await deleteExport(c.env.DB, userId, id)
    throw githubNotFound('Export not found')
  }
  const object = await readExportObject(c.env, record.r2Key)
  return new Response(object.body, {
    status: 200,
    headers: {
      'Content-Type': EXPORT_CONTENT_TYPES[record.format],
      'Content-Length': String(object.size),
      'Content-Disposition': contentDisposition('application/octet-stream', record.filename),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox; form-action 'none'; base-uri 'none'",
    },
  })
})

developmentGithubRoutes.delete('/exports/:id', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const id = exportPathId(c)
  assertExportStorage(c.env)
  const record = await findExport(c.env.DB, userId, id)
  if (!record) throw githubNotFound('Export not found')
  await deleteExportObject(c.env, record.r2Key)
  await deleteExport(c.env.DB, userId, id)
  return c.json({ ok: true, data: { ok: true } })
})
