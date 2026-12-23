import { afterEach, describe, expect, it, vi } from 'vitest'
import { discoverRepositories, searchStoreRepositories, type GithubDiscoverIdentity } from '../src/worker/development/github/discover'
import type { GithubDiscoverQuery } from '../src/shared/development/github/types'

function query(patch: Partial<GithubDiscoverQuery> = {}): GithubDiscoverQuery {
  return {
    chart: 'trending',
    platform: 'all',
    topic: '',
    category: 'all',
    query: '',
    language: '',
    updated: 'any',
    tracked: 'any',
    installerOnly: false,
    updateStatus: 'any',
    sort: 'stars',
    order: 'desc',
    page: 1,
    perPage: 20,
    ...patch,
  }
}

function identity(userId: string, accountId: string | null = null, accountUpdatedAt = 0): GithubDiscoverIdentity {
  return { userId, accountId, accountUpdatedAt }
}

function repo(id: number, name = `repo-${id}`) {
  return {
    id,
    name,
    full_name: `owner/${name}`,
    html_url: `https://github.com/owner/${name}`,
    description: name,
    stargazers_count: id,
    forks_count: 1,
    open_issues_count: 0,
    topics: [],
    archived: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    pushed_at: '2026-01-01T00:00:00Z',
    default_branch: 'main',
    owner: { login: 'owner', avatar_url: 'https://github.com/owner.png' },
  }
}

function searchResult(items: ReturnType<typeof repo>[]) {
  return Response.json({ total_count: items.length, incomplete_results: false, items })
}

function storeParams(patch: Partial<Parameters<typeof searchStoreRepositories>[0]> = {}): Parameters<typeof searchStoreRepositories>[0] {
  return {
    q: '',
    platform: 'all',
    topic: '',
    category: 'all',
    sort: 'stars',
    order: 'desc',
    page: 1,
    perPage: 20,
    language: '',
    updated: 'any',
    tracked: 'any',
    installerOnly: false,
    updateStatus: 'any',
    ...patch,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('github discover cache isolation', () => {
  it('does not share anonymous search results between application users', async () => {
    let searches = 0
    vi.stubGlobal('fetch', vi.fn(async () => searchResult([repo(++searches)])))
    const first = await searchStoreRepositories(storeParams({ q: 'user-isolation' }), null, undefined, identity('user-a'))
    const second = await searchStoreRepositories(storeParams({ q: 'user-isolation' }), null, undefined, identity('user-b'))
    expect(searches).toBe(2)
    expect(first.items[0]?.repo.id).toBe(1)
    expect(second.items[0]?.repo.id).toBe(2)
  })

  it('does not share authenticated results between GitHub accounts', async () => {
    let searches = 0
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/search/repositories')) return searchResult([repo(++searches)])
      return Response.json([])
    }))
    await discoverRepositories(query({ query: 'account-isolation' }), 'token-a', undefined, identity('user-a', 'account-a', 1))
    await discoverRepositories(query({ query: 'account-isolation' }), 'token-b', undefined, identity('user-a', 'account-b', 2))
    await discoverRepositories(query({ query: 'account-isolation' }), 'token-a', undefined, identity('user-a', 'account-a', 1))
    await discoverRepositories(query({ query: 'account-isolation' }), 'token-a', undefined, identity('user-a', 'account-a', 3))
    expect(searches).toBe(3)
  })

  it('reports anonymous filters that need release verification instead of ignoring them', async () => {
    let searches = 0
    vi.stubGlobal('fetch', vi.fn(async () => searchResult([repo(++searches)])))
    const actor = identity('user-unqualified')
    const result = await discoverRepositories(query({ platform: 'windows' }), null, undefined, actor)
    expect(searches).toBe(0)
    expect(result.items).toEqual([])
    expect(result.incomplete).toBe(true)
    expect(result.unqualifiedFilters).toEqual(['platform'])
    const store = await searchStoreRepositories(storeParams({ q: 'abc', platform: 'windows' }), null, undefined, actor)
    expect(store.items).toEqual([])
    expect(store.unqualifiedFilters).toEqual(['platform'])
  })

  it('includes page size and unambiguous query dimensions in the cache key', async () => {
    let searches = 0
    vi.stubGlobal('fetch', vi.fn(async () => searchResult([repo(++searches)])))
    const actor = identity('user-key-shape')
    await discoverRepositories(query({ perPage: 10 }), null, undefined, actor)
    await discoverRepositories(query({ perPage: 20 }), null, undefined, actor)
    await discoverRepositories(query({ query: 'a|b', language: 'c' }), null, undefined, actor)
    await discoverRepositories(query({ query: 'a', language: 'b|c' }), null, undefined, actor)
    expect(searches).toBe(4)
  })

  it('surfaces incomplete GitHub search results through discover and store search', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ total_count: 1, incomplete_results: true, items: [repo(1)] })))
    const actor = identity('user-incomplete')
    const discovered = await discoverRepositories(query({ query: 'incomplete' }), null, undefined, actor)
    expect(discovered.incomplete).toBe(true)
    const stored = await searchStoreRepositories(storeParams({ q: 'incomplete' }), null, undefined, identity('user-incomplete-store'))
    expect(stored.incomplete).toBe(true)
  })

  it('coalesces concurrent identical anonymous searches', async () => {
    let resolveFetch!: (response: Response) => void
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => { resolveFetch = resolve }))
    vi.stubGlobal('fetch', fetchMock)
    const actor = identity('user-single-flight')
    const pending = Array.from({ length: 20 }, () => discoverRepositories(query({ query: 'single-flight' }), null, undefined, actor))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    resolveFetch(searchResult([repo(1)]))
    const results = await Promise.all(pending)
    expect(results.every((result) => result.items[0]?.repo.id === 1)).toBe(true)
  })

  it('coalesces qualified searches and keeps release verification within one pool budget', async () => {
    let searches = 0
    let releases = 0
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/search/repositories')) {
        searches += 1
        return searchResult(Array.from({ length: 50 }, (_, index) => repo(index + 1)))
      }
      if (url.includes('/releases')) releases += 1
      return Response.json([])
    }))
    const actor = identity('user-qualified-single-flight', 'account', 1)
    const pending = Array.from({ length: 20 }, () => discoverRepositories(query({ query: 'qualified' }), 'token', undefined, actor))
    await Promise.all(pending)
    expect(searches).toBe(1)
    expect(releases).toBe(45)
  })
})
