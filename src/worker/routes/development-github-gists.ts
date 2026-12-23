import { Hono } from 'hono'

import { GithubBatchDeleteSchema, GithubBatchUpdateSchema, GithubGistListQuerySchema, GithubTagInputSchema, SavedGistInputSchema } from '@shared/development/github/schemas'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { deleteGistTagsAtomically } from '../development/github/atomic'
import { effectiveGithubToken, githubTokenForUsername } from '../development/github/accounts'
import { createGithubGist, deleteGithubGist, fetchGistDetail, fetchGithubGistRevision, isGistId, isGithubUsername, listGithubGists, listGithubGistRevisions, updateGithubGist } from '../development/github/github-gists'
import { batchUpdateGists, collectDescendantTagIds, deleteGist, deleteGists, findGist, listGistSummaries, listGistSummariesPage, listGistTags, patchGist, searchGistIds, toGistSummary, upsertGist, upsertGistTag } from '../development/github/store'
import { BATCH_BODY_LIMIT, GIST_BODY_LIMIT, GistAccountQuerySchema, GistDetailQuerySchema, GistSearchQuerySchema, GithubGistCreateSchema, GithubGistUpdateSchema, PageQuerySchema, SMALL_BODY_LIMIT, SavedGistPatchSchema, accountQuery, assertGistTags, assertSavedGistData, assertTagNameAvailable, assertTagParent, detailBudget, gistPathId, githubNotFound, listBudget, parseBody, parseQuery, requireToken, resolveGistWriteToken, slugId, userIdOf, writeBudget } from './development-github-support'

export function registerGithubGistRoutes(app: Hono<AppBindings>): void {

app.get('/gist/tags', async (c) => {
  const userId = userIdOf(c)
  await listBudget.spend(c.env, userId)
  const tags = await listGistTags(c.env.DB, userId)
  return c.json({ ok: true, data: { tags } })
})

app.put('/gist/tags/:id', async (c) => {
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

app.delete('/gist/tags/:id', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const id = slugId(c)
  const tags = await listGistTags(c.env.DB, userId)
  if (!tags.some((tag) => tag.id === id)) throw githubNotFound('Gist tag not found')
  const removedTagIds = collectDescendantTagIds(tags, id)
  const { updatedIds } = await deleteGistTagsAtomically(c.env.DB, userId, removedTagIds)
  return c.json({ ok: true, data: { removedTagIds, updatedGistIds: updatedIds } })
})

app.get('/gist/gists', async (c) => {
  await listBudget.spend(c.env, userIdOf(c))
  const gists = await listGistSummaries(c.env.DB, userIdOf(c))
  return c.json({ ok: true, data: { gists } })
})

app.get('/gist/gists/page', async (c) => {
  await listBudget.spend(c.env, userIdOf(c))
  const query = parseQuery(c, PageQuerySchema)
  const page = await listGistSummariesPage(c.env.DB, userIdOf(c), query.after ?? null, query.limit)
  return c.json({ ok: true, data: { gists: page.items, nextCursor: page.nextCursor } })
})

app.get('/gist/gists/search', async (c) => {
  const userId = userIdOf(c)
  await listBudget.spend(c.env, userId)
  const query = parseQuery(c, GistSearchQuerySchema)
  return c.json({ ok: true, data: { ids: await searchGistIds(c.env.DB, userId, query.q) } })
})

app.get('/gist/gists/:id', async (c) => {
  await detailBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const id = gistPathId(c)
  const gist = await findGist(c.env.DB, userId, id)
  if (!gist) throw githubNotFound('Gist not found')
  return c.json({ ok: true, data: { gist } })
})

app.patch('/gist/gists/:id', async (c) => {
  const userId = userIdOf(c)
  await writeBudget.spend(c.env, userId)
  const id = gistPathId(c)
  const body = await parseBody(c, SavedGistPatchSchema, SMALL_BODY_LIMIT)
  if (body.tagIds) await assertGistTags(c, userId, body.tagIds)
  const gist = await patchGist(c.env.DB, userId, id, body)
  if (!gist) throw githubNotFound('Gist not found')
  return c.json({ ok: true, data: { gist: toGistSummary(gist) } })
})

app.put('/gist/gists/:id', async (c) => {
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

app.delete('/gist/gists/:id', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const id = gistPathId(c)
  if (!(await findGist(c.env.DB, userId, id))) throw githubNotFound('Gist not found')
  await deleteGist(c.env.DB, userId, id)
  return c.json({ ok: true, data: { ok: true } })
})

app.post('/gist/gists/batch-delete', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const userId = userIdOf(c)
  const body = await parseBody(c, GithubBatchDeleteSchema, BATCH_BODY_LIMIT)
  const ids = body.ids.filter((id) => isGistId(id))
  if (ids.length !== body.ids.length) throw ApiError.badRequest('Invalid gist id')
  const count = await deleteGists(c.env.DB, userId, ids)
  return c.json({ ok: true, data: { count } })
})

app.post('/gist/gists/batch-update', async (c) => {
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
app.get('/gist/detail', async (c) => {
  const userId = userIdOf(c)
  await detailBudget.spend(c.env, userId)
  const query = parseQuery(c, GistDetailQuerySchema)
  if (!isGistId(query.gist)) throw ApiError.badRequest('Invalid gist id')
  const token = await effectiveGithubToken(c.env, c.env.DB, userId, query.account)
  const gist = await fetchGistDetail(query.gist, token)
  return c.json({ ok: true, data: gist })
})

app.get('/gist/public', async (c) => {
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

app.get('/gist/mine', async (c) => {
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

app.get('/gist/users/:username/gists', async (c) => {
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

app.post('/gist/github-gists', async (c) => {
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

app.get('/gist/github-gists/:id/revisions', async (c) => {
  const userId = userIdOf(c)
  await detailBudget.spend(c.env, userId)
  const id = gistPathId(c)
  const query = parseQuery(c, GistAccountQuerySchema)
  const token = await effectiveGithubToken(c.env, c.env.DB, userId, query.account)
  const revisions = await listGithubGistRevisions(id, token)
  return c.json({ ok: true, data: { revisions } })
})

app.get('/gist/github-gists/:id/revisions/:sha', async (c) => {
  const userId = userIdOf(c)
  await detailBudget.spend(c.env, userId)
  const id = gistPathId(c)
  const query = parseQuery(c, GistAccountQuerySchema)
  const token = await effectiveGithubToken(c.env, c.env.DB, userId, query.account)
  const revision = await fetchGithubGistRevision(id, c.req.param('sha'), token)
  return c.json({ ok: true, data: { gist: revision } })
})

app.get('/gist/github-gists/:id', async (c) => {
  await detailBudget.spend(c.env, userIdOf(c))
  const id = gistPathId(c)
  const token = requireToken(
    await effectiveGithubToken(c.env, c.env.DB, userIdOf(c), accountQuery(c)),
    'Add a GitHub account before changing gists',
  )
  const gist = await fetchGistDetail(id, token)
  return c.json({ ok: true, data: { gist } })
})

app.patch('/gist/github-gists/:id', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const id = gistPathId(c)
  const body = await parseBody(c, GithubGistUpdateSchema, GIST_BODY_LIMIT)
  const token = await resolveGistWriteToken(c, id, body.account)
  const gist = await updateGithubGist(id, { description: body.description, files: body.files }, token)
  return c.json({ ok: true, data: { gist } })
})

app.delete('/gist/github-gists/:id', async (c) => {
  await writeBudget.spend(c.env, userIdOf(c))
  const id = gistPathId(c)
  const token = await resolveGistWriteToken(c, id, accountQuery(c))
  await deleteGithubGist(id, token)
  return c.json({ ok: true, data: { ok: true } })
})
}
