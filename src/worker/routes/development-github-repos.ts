import { Hono } from 'hono'

import { GithubBatchDeleteSchema, GithubBatchUpdateSchema, GithubBatchUpsertReposSchema, GithubCollectionInputSchema, GithubRepoFileQuerySchema, GithubRepoTreeQuerySchema, GithubTagInputSchema, SavedGithubRepoInputSchema } from '@shared/development/github/schemas'
import { MAX_GITHUB_IMAGE_URL_CHARS, checkGithubImageUrl, normalizeGithubImageUrl } from '@shared/development/github/image'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { deleteCollectionsAtomically, deleteReposAtomically, deleteTagsAtomically } from '../development/github/atomic'
import { downloadReadmeImage } from '../cloudflare/catalog'
import { listAccountViews, effectiveGithubToken } from '../development/github/accounts'
import { getGithubPreferences, listApps } from '../development/github/apps'
import { fetchRepositoryFile, fetchRepositoryTree } from '../development/github/github-files'
import { parseRepoFullName } from '../development/github/github-repos'
import { listMirrors } from '../development/github/mirrors'
import { batchUpdateRepos, batchUpsertRepos, collectDescendantTagIds, countGists, countRepos, findCollection, findMissingRepoIds, findRepo, listCollections, listGistSummaries, listGistTags, listRepos, listReposPage, listTags, upsertCollection, upsertRepo, upsertTag } from '../development/github/store'
import { BATCH_BODY_LIMIT, BootstrapQuerySchema, PageQuerySchema, REPO_BODY_LIMIT, REPO_ID_PATTERN, SMALL_BODY_LIMIT, assertCollectionParent, assertRepoTags, assertTagNameAvailable, assertTagParent, detailBudget, githubNotFound, imageBudget, listBudget, parseBody, parseQuery, repoPathId, slugId, userIdOf, writeBudget } from './development-github-support'

export function registerGithubRepoRoutes(app: Hono<AppBindings>): void {

app.get('/health', (c) => c.json({ ok: true, data: { ready: true } }))

app.get('/image', async (c) => {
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

app.get('/bootstrap', async (c) => {
  const userId = userIdOf(c)
  await listBudget.spend(c.env, userId)
  const query = parseQuery(c, BootstrapQuerySchema)
  const [tags, repos, collections, gistTags, gists, mirrors, accounts, apps, preferences, repoCount, gistCount] = await Promise.all([
    listTags(c.env.DB, userId),
    listRepos(c.env.DB, userId, query.limit),
    listCollections(c.env.DB, userId),
    listGistTags(c.env.DB, userId),
    listGistSummaries(c.env.DB, userId, query.limit),
    listMirrors(c.env.DB, userId),
    listAccountViews(c.env.DB, userId),
    listApps(c.env.DB, userId),
    getGithubPreferences(c.env.DB, userId),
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
      preferences,
      capabilities: { exports: Boolean(c.env.FILES), oauthDeviceFlow: Boolean(c.env.GITHUB_OAUTH_CLIENT_ID?.trim()) },
      counts: { repos: repoCount, gists: gistCount },
      truncated: { repos: repoCount > repos.length, gists: gistCount > gists.length },
    },
  })
})

app.get('/tags', async (c) => {
  const userId = userIdOf(c)
  await listBudget.spend(c.env, userId)
  const tags = await listTags(c.env.DB, userId)
  return c.json({ ok: true, data: { tags } })
})

app.put('/tags/:id', async (c) => {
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

app.delete('/tags/:id', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const id = slugId(c)
  const tags = await listTags(c.env.DB, userId)
  if (!tags.some((tag) => tag.id === id)) throw githubNotFound('Tag not found')
  const removedTagIds = collectDescendantTagIds(tags, id)
  const { updatedIds } = await deleteTagsAtomically(c.env.DB, userId, removedTagIds)
  return c.json({ ok: true, data: { removedTagIds, updatedRepoIds: updatedIds } })
})

app.get('/repos', async (c) => {
  const userId = userIdOf(c)
  await listBudget.spend(c.env, userId)
  const query = parseQuery(c, BootstrapQuerySchema)
  const repos = await listRepos(c.env.DB, userId, query.limit)
  const total = await countRepos(c.env.DB, userId)
  return c.json({ ok: true, data: { repos, total, truncated: total > repos.length } })
})

app.get('/repos/page', async (c) => {
  await listBudget.spend(c.env, userIdOf(c))
  const query = parseQuery(c, PageQuerySchema)
  const page = await listReposPage(c.env.DB, userIdOf(c), query.after ?? null, query.limit)
  return c.json({ ok: true, data: { repos: page.items, nextCursor: page.nextCursor } })
})

app.put('/repos/:id', async (c) => {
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

app.delete('/repos/:id', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const id = repoPathId(c)
  if (!(await findRepo(c.env.DB, userId, id))) throw githubNotFound('Repository not found')
  await deleteReposAtomically(c.env.DB, userId, [id])
  return c.json({ ok: true, data: { ok: true } })
})

app.post('/repos/batch-upsert', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const body = await parseBody(c, GithubBatchUpsertReposSchema, BATCH_BODY_LIMIT * 16)
  const ids = new Set<string>()
  const tagIds = new Set<string>()
  for (const entry of body.repos) {
    if (ids.has(entry.id)) throw ApiError.badRequest('Repository ids must be unique')
    ids.add(entry.id)
    if (!parseRepoFullName(entry.repo.fullName)) {
      throw ApiError.badRequest('A repository must be named owner/name')
    }
    for (const tagId of entry.repo.tagIds) tagIds.add(tagId)
  }
  await assertRepoTags(c, userId, Array.from(tagIds))
  const repos = await batchUpsertRepos(c.env.DB, userId, body.repos.map((entry) => ({
    id: entry.id,
    fullName: entry.repo.fullName,
    url: entry.repo.url,
    data: entry.repo.data,
    tagIds: Array.from(new Set(entry.repo.tagIds)),
    pinned: entry.repo.pinned,
    favorited: entry.repo.favorited,
    notes: entry.repo.notes,
    createdAt: entry.repo.createdAt,
  })))
  return c.json({ ok: true, data: { repos } })
})

app.post('/repos/batch-delete', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const body = await parseBody(c, GithubBatchDeleteSchema, BATCH_BODY_LIMIT)
  const ids = body.ids.filter((id) => REPO_ID_PATTERN.test(id))
  if (ids.length !== body.ids.length) throw ApiError.badRequest('Invalid repository id')
  const { count } = await deleteReposAtomically(c.env.DB, userId, ids)
  return c.json({ ok: true, data: { count } })
})

app.post('/repos/batch-update', async (c) => {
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

app.get('/collections', async (c) => {
  const userId = userIdOf(c)
  await listBudget.spend(c.env, userId)
  const collections = await listCollections(c.env.DB, userId)
  return c.json({ ok: true, data: { collections } })
})

app.put('/collections/:id', async (c) => {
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

app.delete('/collections/:id', async (c) => {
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

app.get('/file-tree', async (c) => {
  const userId = userIdOf(c)
  await detailBudget.spend(c.env, userId)
  const query = parseQuery(c, GithubRepoTreeQuerySchema)
  if (!parseRepoFullName(query.repo)) throw ApiError.badRequest('A repository must be named owner/name')
  const token = await effectiveGithubToken(c.env, c.env.DB, userId)
  const tree = await fetchRepositoryTree(query.repo, query.ref ?? 'HEAD', query.path, token)
  return c.json({ ok: true, data: tree })
})

app.get('/file', async (c) => {
  const userId = userIdOf(c)
  await detailBudget.spend(c.env, userId)
  const query = parseQuery(c, GithubRepoFileQuerySchema)
  if (!parseRepoFullName(query.repo)) throw ApiError.badRequest('A repository must be named owner/name')
  const token = await effectiveGithubToken(c.env, c.env.DB, userId)
  const file = await fetchRepositoryFile(query.repo, query.ref, query.path, token)
  return c.json({ ok: true, data: file })
})

}
