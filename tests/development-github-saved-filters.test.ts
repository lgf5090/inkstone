import { describe, expect, it } from 'vitest'
import type { GithubTag, SavedGithubRepo } from '@shared/development/github/types'
import { buildRepoFilterRules, matchesRepoRules, parseSavedRepoFilters, parseSavedStoreSearches } from '../src/client/features/development/github/lib/saved-filters'

function repo(overrides: Partial<SavedGithubRepo> = {}): SavedGithubRepo {
  return {
    id: '1',
    fullName: 'acme/tool',
    url: 'https://github.com/acme/tool',
    data: {
      id: 1,
      name: 'tool',
      fullName: 'acme/tool',
      url: 'https://github.com/acme/tool',
      description: null,
      homepage: null,
      owner: { login: 'acme', avatarUrl: '' },
      language: 'TypeScript',
      stargazersCount: 1,
      forksCount: 0,
      openIssuesCount: 0,
      topics: [],
      license: null,
      isArchived: false,
      createdAt: '2024-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      defaultBranch: 'main',
      size: 1,
    },
    tagIds: [],
    pinned: false,
    favorited: false,
    notes: '',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

const tags: GithubTag[] = [
  { id: 'root', name: 'Root', color: '#000000', parentId: null, sortOrder: 0, createdAt: 1, updatedAt: 1 },
  { id: 'child', name: 'Child', color: '#000000', parentId: 'root', sortOrder: 0, createdAt: 1, updatedAt: 1 },
]

describe('saved github filters', () => {
  it('matches structured repository rules without eval', () => {
    const now = Date.parse('2026-06-01T00:00:00Z')
    const item = repo({ tagIds: ['child'], pinned: true, favorited: true, notes: 'Useful CLI', updatedAt: parseDate('2026-05-30T00:00:00Z') })
    const rules = buildRepoFilterRules({ tagId: 'root', language: 'typescript', pinned: true, favorited: true, updatedDays: '7', notes: 'cli' })
    expect(matchesRepoRules(item, rules, tags, now)).toBe(true)
    expect(matchesRepoRules(item, rules, tags, parseDate('2026-06-30T00:00:00Z'))).toBe(false)
    expect(matchesRepoRules({ ...item, pinned: false }, rules, tags, now)).toBe(false)
    expect(matchesRepoRules({ ...item, notes: 'other' }, rules, tags, now)).toBe(false)
  })

  it('filters repositories by computed health level', () => {
    const now = Date.parse('2026-06-01T00:00:00Z')
    const healthy = repo({
      data: {
        ...repo().data,
        updatedAt: '2026-05-25T00:00:00Z',
        stargazersCount: 5000,
        forksCount: 500,
        openIssuesCount: 10,
        license: 'MIT',
      },
    })
    const archived = { ...healthy, data: { ...healthy.data, isArchived: true } }
    const rules = buildRepoFilterRules({ tagId: '', language: '', pinned: false, favorited: false, updatedDays: 'any', notes: '', health: 'healthy' })
    expect(matchesRepoRules(healthy, rules, tags, now)).toBe(true)
    expect(matchesRepoRules(archived, rules, tags, now)).toBe(false)
    expect(matchesRepoRules(repo(), buildRepoFilterRules({ tagId: '', language: '', pinned: false, favorited: false, updatedDays: 'any', notes: '', health: 'stale' }), tags, now)).toBe(true)
    expect(parseSavedRepoFilters([{ id: 'h', name: 'Health', rules: [{ field: 'health', operator: 'is', value: 'healthy' }] }])[0]?.rules).toEqual([{ field: 'health', operator: 'is', value: 'healthy' }])
  })

  it('drops malformed stored filters and searches', () => {
    expect(parseSavedRepoFilters([{ id: 'a', name: 'Good', rules: [{ field: 'pinned', operator: 'is', value: true }, { field: 'bad', operator: 'x', value: 1 }] }])).toEqual([
      expect.objectContaining({ id: 'a', name: 'Good', rules: [{ field: 'pinned', operator: 'is', value: true }] }),
    ])
    expect(parseSavedRepoFilters('bad')).toEqual([])
    const searches = parseSavedStoreSearches([{ id: 's', name: 'AI', query: 'agent', platform: 'linux', filters: { language: 'Rust', installerOnly: true } }])
    expect(searches[0]).toMatchObject({ id: 's', name: 'AI', query: 'agent', platform: 'linux', filters: { language: 'Rust', installerOnly: true } })
  })
})

function parseDate(value: string): number {
  return Date.parse(value)
}