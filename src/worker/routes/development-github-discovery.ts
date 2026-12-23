import { Hono } from 'hono'

import { GithubDevProfileQuerySchema, GithubDiscoverQuerySchema, GithubSearchQuerySchema, GithubStoreSearchQuerySchema } from '@shared/development/github/schemas'
import type { AppBindings } from '../env'
import { effectiveGithubAccount, effectiveGithubToken } from '../development/github/accounts'
import { listApps } from '../development/github/apps'
import { fetchDeveloperProfile } from '../development/github/dev-profile'
import { createTrackedLookup, discoverRepositories, searchStoreRepositories } from '../development/github/discover'
import { searchRepositories } from '../development/github/github-repos'
import { anonymousBudgetKey, anonymousDiscoverBudget, anonymousSearchBudget, detailBudget, discoverBudget, parseQuery, searchBudget, userIdOf } from './development-github-support'

export function registerGithubDiscoveryRoutes(app: Hono<AppBindings>): void {

app.get('/search', async (c) => {
  const userId = userIdOf(c)
  const query = parseQuery(c, GithubSearchQuerySchema)
  const token = await effectiveGithubToken(c.env, c.env.DB, userId)
  if (token) await searchBudget.spend(c.env, userId)
  else await anonymousSearchBudget.spend(c.env, await anonymousBudgetKey(c))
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

app.get('/discover', async (c) => {
  const userId = userIdOf(c)
  const query = parseQuery(c, GithubDiscoverQuerySchema)
  const account = await effectiveGithubAccount(c.env, c.env.DB, userId)
  const token = account?.token ?? null
  if (token) await discoverBudget.spend(c.env, userId)
  else await anonymousDiscoverBudget.spend(c.env, await anonymousBudgetKey(c))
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

app.get('/search/store', async (c) => {
  const userId = userIdOf(c)
  const query = parseQuery(c, GithubStoreSearchQuerySchema)
  const account = await effectiveGithubAccount(c.env, c.env.DB, userId)
  const token = account?.token ?? null
  if (token) await searchBudget.spend(c.env, userId)
  else await anonymousSearchBudget.spend(c.env, await anonymousBudgetKey(c))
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

app.get('/dev-profile', async (c) => {
  const userId = userIdOf(c)
  await detailBudget.spend(c.env, userId)
  const query = parseQuery(c, GithubDevProfileQuerySchema)
  const token = await effectiveGithubToken(c.env, c.env.DB, userId)
  return c.json({ ok: true, data: { profile: await fetchDeveloperProfile(query.login, token) } })
})
}
