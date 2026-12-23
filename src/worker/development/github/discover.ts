import { DISCOVER_CACHE_TTL_MS, DISCOVER_VERIFY_LIMIT } from '@shared/development/github/limits'
import type {
  GithubDiscoverCategory,
  GithubDiscoverItem,
  GithubDiscoverQuery,
  GithubDiscoverResult,
  GithubSortKey,
} from '@shared/development/github/types'
import { ApiError } from '../../lib/errors'
import { searchRepositoriesByQuery } from './github-repos'
import {
  cachedPool,
  cachedResult,
  cacheKey,
  createPool,
  readPool,
  writeCache,
  writePool,
  type QualifiedPool,
} from './discover-cache'
import {
  buildDiscoverQuery,
  keepsItem,
  matchesCategory,
  needsQualification,
  needsTrackedFilter,
  sortedCandidates,
  unqualifiedFilters,
  type GithubDiscoverIdentity,
  type TrackedLookup,
} from './discover-query'
import { VERIFY_CONCURRENCY, mapWithConcurrency, verifyItem } from './discover-verify'

export {
  buildDiscoverQuery,
  createTrackedLookup,
  unqualifiedFilters,
  type GithubDiscoverIdentity,
  type TrackedLookup,
} from './discover-query'

const SEARCH_PER_PAGE = 50
const MAX_SCAN_PAGES = 4
const MAX_POOL_ITEMS = 100

async function buildPool(
  key: string,
  query: GithubDiscoverQuery,
  token: string,
  target: number,
  tracked?: TrackedLookup,
): Promise<QualifiedPool> {
  let pool = readPool(key)
  if (!pool) {
    pool = createPool()
    writePool(key, pool)
  }
  const built = buildDiscoverQuery(query)
  while (
    pool.items.length < target
    && !pool.exhausted
    && pool.verifyBudget > 0
    && pool.nextPage <= MAX_SCAN_PAGES
  ) {
    const search = await searchRepositoriesByQuery(
      built.q,
      built.sort === 'forks' ? 'forks' : built.sort,
      built.order,
      pool.nextPage,
      SEARCH_PER_PAGE,
      token,
    )
    pool.total = search.total
    pool.nextPage += 1
    pool.incomplete ||= search.incomplete
    if (pool.incomplete || search.items.length < SEARCH_PER_PAGE) pool.exhausted = true
    const candidates = search.items
      .map((repo) => ({ repo, release: null }))
      .filter((item) => matchesCategory(item, query.category))
    pool.scanned += candidates.length
    const verifyCount = Math.min(pool.verifyBudget, candidates.length)
    if (verifyCount === 0) break
    const head = candidates.slice(0, verifyCount)
    pool.verifyBudget -= head.length
    const checked = await mapWithConcurrency(head, VERIFY_CONCURRENCY, (item) => verifyItem(item, query.platform, token))
    pool.checked += checked.length
    for (const result of checked) {
      if (!result.ok) {
        pool.failed += 1
        continue
      }
      if (keepsItem(result.item, query, tracked)) pool.items.push(result.item)
    }
  }
  if (pool.items.length === 0 && pool.checked > 0 && pool.failed === pool.checked) {
    throw new ApiError(502, 'github_upstream', 'GitHub release lookup failed for every candidate')
  }
  if (query.sort !== 'best-match' && query.query.trim()) {
    pool.items = sortedCandidates(pool.items, query)
  }
  pool.expiresAt = Date.now() + DISCOVER_CACHE_TTL_MS
  writePool(key, pool)
  return pool
}

function ensurePool(
  key: string,
  query: GithubDiscoverQuery,
  token: string,
  target: number,
  tracked?: TrackedLookup,
): Promise<QualifiedPool> {
  return cachedPool(key, () => buildPool(key, query, token, target, tracked))
}

export function discoverRepositories(
  query: GithubDiscoverQuery,
  token: string | null,
  tracked: TrackedLookup | undefined,
  identity: GithubDiscoverIdentity,
): Promise<GithubDiscoverResult> {
  const poolKey = cacheKey(query, token, tracked?.signature ?? '', identity)
  const resultKey = JSON.stringify([query.page, query.perPage, poolKey])
  return cachedResult(resultKey, () => runDiscover(query, token, tracked, poolKey, resultKey))
}

function emptyResult(
  query: GithubDiscoverQuery,
  total: number,
  hasNext: boolean,
  incomplete: boolean,
  unqualified: string[],
  verified: boolean,
): GithubDiscoverResult {
  return {
    chart: query.chart,
    platform: query.platform,
    topic: query.topic,
    category: query.category,
    query: query.query,
    page: query.page,
    perPage: query.perPage,
    total,
    hasNext,
    incomplete,
    items: [],
    verified,
    checked: 0,
    ...(unqualified.length > 0 ? { unqualifiedFilters: unqualified } : {}),
  }
}

async function runDiscover(
  query: GithubDiscoverQuery,
  token: string | null,
  tracked: TrackedLookup | undefined,
  poolKey: string,
  resultKey: string,
): Promise<GithubDiscoverResult> {
  const unqualified = unqualifiedFilters(query, token)
  if (unqualified.length > 0) {
    const result = emptyResult(query, 0, false, true, unqualified, false)
    writeCache(resultKey, result)
    return result
  }
  if (!token || !needsQualification(query)) {
    const built = buildDiscoverQuery(query)
    const search = await searchRepositoriesByQuery(
      built.q,
      built.sort === 'forks' ? 'forks' : built.sort,
      built.order,
      query.page,
      query.perPage,
      token,
    )
    const initial: GithubDiscoverItem[] = search.items.map((repo) => ({ repo, release: null }))
    const verified = Boolean(token) && initial.length > 0
    const head = verified ? initial.slice(0, DISCOVER_VERIFY_LIMIT) : []
    const tail = initial.slice(head.length)
    const checkedItems = verified
      ? (await mapWithConcurrency(head, VERIFY_CONCURRENCY, (item) => verifyItem(item, query.platform, token))).map((result) => result.item)
      : []
    const combined = [...checkedItems, ...tail]
    const filtered = tracked && needsTrackedFilter(query)
      ? combined.filter((item) => keepsItem(item, query, tracked))
      : combined
    const total = filtered === combined ? search.total : filtered.length
    const result: GithubDiscoverResult = {
      chart: query.chart,
      platform: query.platform,
      topic: query.topic,
      category: query.category,
      query: query.query,
      page: query.page,
      perPage: query.perPage,
      total,
      hasNext: query.page * query.perPage < total,
      incomplete: search.incomplete,
      items: filtered,
      verified,
      checked: checkedItems.length,
    }
    writeCache(resultKey, result)
    return result
  }

  const target = Math.min(query.page * query.perPage + 1, MAX_POOL_ITEMS)
  const pool = await ensurePool(poolKey, query, token, target, tracked)
  const start = (query.page - 1) * query.perPage
  const result: GithubDiscoverResult = {
    chart: query.chart,
    platform: query.platform,
    topic: query.topic,
    category: query.category,
    query: query.query,
    page: query.page,
    perPage: query.perPage,
    total: pool.items.length,
    hasNext: pool.items.length > query.page * query.perPage,
    incomplete: pool.incomplete,
    items: pool.items.slice(start, start + query.perPage),
    verified: true,
    checked: pool.checked,
  }
  writeCache(resultKey, result)
  return result
}

export interface GithubStoreSearchParams {
  q: string
  platform: GithubDiscoverQuery['platform']
  topic: string
  category: GithubDiscoverCategory
  sort: GithubSortKey
  order: 'asc' | 'desc'
  page: number
  perPage: number
  language: string
  updated: GithubDiscoverQuery['updated']
  tracked: GithubDiscoverQuery['tracked']
  installerOnly: boolean
  updateStatus: GithubDiscoverQuery['updateStatus']
}

export function searchStoreRepositories(
  params: GithubStoreSearchParams,
  token: string | null,
  tracked: TrackedLookup | undefined,
  identity: GithubDiscoverIdentity,
): Promise<GithubDiscoverResult> {
  const query: GithubDiscoverQuery = {
    chart: 'trending',
    platform: params.platform,
    topic: params.topic,
    category: params.category,
    query: params.q,
    language: params.language,
    updated: params.updated,
    tracked: params.tracked,
    installerOnly: params.installerOnly,
    updateStatus: params.updateStatus,
    sort: params.sort,
    order: params.order,
    page: params.page,
    perPage: params.perPage,
  }
  const poolKey = JSON.stringify(['store-search', cacheKey(query, token, tracked?.signature ?? '', identity)])
  const resultKey = JSON.stringify([params.page, params.perPage, poolKey])
  return cachedResult(resultKey, () => runStoreSearch(params, query, token, tracked, poolKey, resultKey))
}

async function runStoreSearch(
  params: GithubStoreSearchParams,
  query: GithubDiscoverQuery,
  token: string | null,
  tracked: TrackedLookup | undefined,
  poolKey: string,
  resultKey: string,
): Promise<GithubDiscoverResult> {
  if (!token) {
    const unqualified = unqualifiedFilters(query, token)
    if (unqualified.length > 0) {
      const result = emptyResult({ ...query, category: 'all' }, 0, false, true, unqualified, false)
      writeCache(resultKey, result)
      return result
    }
    const built = buildDiscoverQuery(query)
    const search = await searchRepositoriesByQuery(
      built.q,
      built.sort === 'forks' ? 'forks' : built.sort,
      built.order,
      params.page,
      params.perPage,
      null,
    )
    const items: GithubDiscoverItem[] = search.items.map((repo) => ({ repo, release: null }))
    const filtered = tracked && needsTrackedFilter(query)
      ? items.filter((item) => keepsItem(item, query, tracked))
      : items
    const total = filtered === items ? search.total : filtered.length
    const result: GithubDiscoverResult = {
      chart: 'trending',
      platform: params.platform,
      topic: params.topic,
      category: 'all',
      query: params.q,
      page: params.page,
      perPage: params.perPage,
      total,
      hasNext: params.page * params.perPage < total,
      incomplete: search.incomplete,
      items: filtered,
      verified: false,
      checked: 0,
    }
    writeCache(resultKey, result)
    return result
  }
  const target = Math.min(params.page * params.perPage + 1, MAX_POOL_ITEMS)
  const pool = await ensurePool(poolKey, query, token, target, tracked)
  const start = (params.page - 1) * params.perPage
  const result: GithubDiscoverResult = {
    chart: 'trending',
    platform: params.platform,
    topic: params.topic,
    category: 'all',
    query: params.q,
    page: params.page,
    perPage: params.perPage,
    total: pool.items.length,
    hasNext: pool.items.length > params.page * params.perPage,
    incomplete: pool.incomplete,
    items: pool.items.slice(start, start + params.perPage),
    verified: true,
    checked: pool.checked,
  }
  writeCache(resultKey, result)
  return result
}