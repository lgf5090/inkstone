import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SavedGithubRepo } from '@shared/development/github/types'
import type { PublicUser } from '@shared/types'
import { useSession } from '../src/client/store/session'
import { githubApi } from '../src/client/features/development/github/api'
import { clearGithubSessionState, useGithubStore } from '../src/client/features/development/github/store'

const privateRepo: SavedGithubRepo = {
  id: 'private',
  fullName: 'owner/private',
  url: 'https://github.com/owner/private',
  data: {
    id: 1,
    name: 'private',
    fullName: 'owner/private',
    url: 'https://github.com/owner/private',
    description: null,
    homepage: null,
    owner: { login: 'owner', avatarUrl: '' },
    language: null,
    stargazersCount: 0,
    forksCount: 0,
    openIssuesCount: 0,
    topics: [],
    license: null,
    isArchived: false,
    createdAt: '',
    updatedAt: '',
    defaultBranch: 'main',
    size: 0,
  },
  tagIds: [],
  pinned: false,
  favorited: false,
  notes: '',
  createdAt: 1,
  updatedAt: 1,
}

beforeEach(() => {
  localStorage.clear()
  useGithubStore.setState({
    status: 'ready',
    error: null,
    tags: [],
    repos: [privateRepo],
    collections: [],
    gistTags: [],
    gists: [],
    mirrors: [],
    accounts: [],
    apps: [],
    activeAccountId: 'account-a',
    capabilities: { exports: true },
    repoTotal: 1,
    gistTotal: 0,
    truncatedRepos: false,
    truncatedGists: false,
  })
})

afterEach(() => {
  useSession.setState({ user: null })
  clearGithubSessionState()
  vi.restoreAllMocks()
})

describe('GitHub application account isolation', () => {
  it('clears in-memory data and local preferences on session clear', () => {
    localStorage.setItem('inkstone.development.github.search-history', JSON.stringify(['private/repo']))
    clearGithubSessionState()
    expect(useGithubStore.getState()).toMatchObject({
      status: 'idle',
      repos: [],
      accounts: [],
      activeAccountId: null,
      repoTotal: 0,
      capabilities: { exports: false },
    })
    expect(localStorage.getItem('inkstone.development.github.search-history')).toBeNull()
  })

  it('clears the store when the signed-in application user changes', () => {
    useSession.setState({ user: { id: 'user-a' } as PublicUser })
    useGithubStore.setState({ status: 'ready', repos: [privateRepo], activeAccountId: 'account-a' })
    useSession.setState({ user: { id: 'user-b' } as PublicUser })
    expect(useGithubStore.getState().status).toBe('idle')
    expect(useGithubStore.getState().repos).toEqual([])
    expect(useGithubStore.getState().activeAccountId).toBeNull()
  })

  it('does not start a queued write after the session changes', async () => {
    const upsert = vi.spyOn(githubApi, 'upsertRepo').mockResolvedValue(privateRepo)
    const pending = useGithubStore.getState().upsertRepo(privateRepo)
    clearGithubSessionState()
    await pending
    expect(upsert).not.toHaveBeenCalled()
    expect(useGithubStore.getState().repos).toEqual([])
  })

  it('serializes single repository writes with batch deletion', async () => {
    const second = { ...privateRepo, id: '2', fullName: 'owner/second' }
    let resolveWrite!: (value: SavedGithubRepo) => void
    vi.spyOn(githubApi, 'upsertRepo').mockImplementation(() => new Promise((resolve) => { resolveWrite = resolve }))
    vi.spyOn(githubApi, 'batchDeleteRepos').mockResolvedValue({ count: 1 })
    const write = useGithubStore.getState().upsertRepo(second)
    const remove = useGithubStore.getState().batchDeleteRepos(['2'])
    await Promise.resolve()
    expect(githubApi.batchDeleteRepos).not.toHaveBeenCalled()
    resolveWrite(second)
    await Promise.all([write, remove])
    expect(useGithubStore.getState().repos.some((repo) => repo.id === '2')).toBe(false)
  })

  it('ignores a bootstrap response that arrives after session clear', async () => {
    useGithubStore.setState({ status: 'idle' })
    let resolveBootstrap!: (value: Awaited<ReturnType<typeof githubApi.bootstrap>>) => void
    vi.spyOn(githubApi, 'bootstrap').mockImplementation(() => new Promise((resolve) => { resolveBootstrap = resolve }))
    const pending = useGithubStore.getState().load()
    clearGithubSessionState()
    resolveBootstrap({
      tags: [],
      repos: [privateRepo],
      collections: [],
      gistTags: [],
      gists: [],
      mirrors: [],
      accounts: [],
      apps: [],
      counts: { repos: 1, gists: 0 },
      truncated: { repos: false, gists: false },
      capabilities: { exports: true },
    })
    await pending
    expect(useGithubStore.getState().status).toBe('idle')
    expect(useGithubStore.getState().repos).toEqual([])
  })
})
