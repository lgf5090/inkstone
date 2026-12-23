import { Hono } from 'hono'

import type { GithubRepoDetailPart } from '@shared/development/github/types'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { effectiveGithubToken } from '../development/github/accounts'
import { REPO_DETAIL_PARTS, fetchRepoDetail, fetchRepository, fetchStarredRepos, parseRepoFullName } from '../development/github/github-repos'
import { RepoDetailQuerySchema, RepoLookupQuerySchema, StarredQuerySchema, detailBudget, listBudget, parseQuery, requireToken, userIdOf } from './development-github-support'

export function registerGithubStoreRoutes(app: Hono<AppBindings>): void {

app.get('/starred', async (c) => {
  const userId = userIdOf(c)
  await listBudget.spend(c.env, userId)
  const query = parseQuery(c, StarredQuerySchema)
  const token = requireToken(
    await effectiveGithubToken(c.env, c.env.DB, userId),
    'Add a GitHub account before syncing starred repositories',
  )
  return c.json({ ok: true, data: await fetchStarredRepos(query.page, query.per_page, token) })
})

app.get('/repo-lookup', async (c) => {
  const userId = userIdOf(c)
  await detailBudget.spend(c.env, userId)
  const query = parseQuery(c, RepoLookupQuerySchema)
  if (!parseRepoFullName(query.repo)) throw ApiError.badRequest('A repository must be named owner/name')
  const token = await effectiveGithubToken(c.env, c.env.DB, userId)
  return c.json({ ok: true, data: { repo: await fetchRepository(query.repo, token) } })
})

app.get('/repo-detail', async (c) => {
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
}
