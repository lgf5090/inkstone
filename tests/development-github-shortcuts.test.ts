import { describe, expect, it } from 'vitest'
import { gotoKeyToTab, nextRowIndex } from '../src/client/features/development/github/lib/shortcuts'
import { computeRepoHealth } from '../src/client/features/development/github/lib/health'
import type { GithubRepo } from '@shared/development/github/types'

const baseRepo: GithubRepo = {
  id: 1,
  name: 'tool',
  fullName: 'acme/tool',
  url: 'https://github.com/acme/tool',
  description: null,
  homepage: null,
  owner: { login: 'acme', avatarUrl: '' },
  language: 'TypeScript',
  stargazersCount: 5000,
  forksCount: 500,
  openIssuesCount: 0,
  topics: [],
  license: 'MIT',
  isArchived: false,
  createdAt: '2024-01-01T00:00:00Z',
  updatedAt: '2026-05-25T00:00:00Z',
  defaultBranch: 'main',
  size: 10,
}

describe('github shortcuts helpers', () => {
  it('maps go-to sequences and clamps row navigation', () => {
    expect(gotoKeyToTab('r')).toBe('repos')
    expect(gotoKeyToTab('g')).toBe('gists')
    expect(gotoKeyToTab('s')).toBe('store')
    expect(gotoKeyToTab('x')).toBeNull()
    expect(nextRowIndex(-1, -1, 3, 1)).toBe(0)
    expect(nextRowIndex(-1, -1, 3, -1)).toBe(2)
    expect(nextRowIndex(1, 0, 3, 1)).toBe(2)
    expect(nextRowIndex(2, 0, 3, 1)).toBe(2)
    expect(nextRowIndex(0, 2, 3, -1)).toBe(0)
    expect(nextRowIndex(-1, -1, 0, 1)).toBe(-1)
  })

  it('scores active, archived and dead repositories', () => {
    const now = Date.parse('2026-06-01T00:00:00Z')
    expect(computeRepoHealth(baseRepo, now)).toEqual({ score: 90, level: 'healthy' })
    expect(computeRepoHealth({ ...baseRepo, isArchived: true }, now)).toEqual({ score: 0, level: 'stale' })
    expect(computeRepoHealth({ ...baseRepo, updatedAt: '2024-01-01T00:00:00Z', stargazersCount: 0, forksCount: 0, license: null, openIssuesCount: 3 }, now).level).toBe('stale')
  })
})