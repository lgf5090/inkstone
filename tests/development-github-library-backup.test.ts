import { describe, expect, it } from 'vitest'
import { parseLibraryBackup, planLibraryImport, type LibrarySnapshot } from '../src/client/features/development/github/lib/library-backup'

const repoData = {
  id: 1,
  name: 'demo',
  fullName: 'octo/demo',
  url: 'https://github.com/octo/demo',
  description: 'Demo repository',
  homepage: null,
  owner: { login: 'octo', avatarUrl: 'https://avatars.githubusercontent.com/u/1' },
  language: 'TypeScript',
  stargazersCount: 10,
  forksCount: 2,
  openIssuesCount: 0,
  topics: [],
  license: null,
  isArchived: false,
  createdAt: '2025-01-01T00:00:00Z',
  updatedAt: '2025-01-02T00:00:00Z',
  defaultBranch: 'main',
  size: 100,
}

function backup(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 2,
    exportedAt: '2025-01-03T00:00:00Z',
    tags: [
      { id: 'child', name: 'Child', color: '#64748b', parentId: 'parent', sortOrder: 1, createdAt: 1, updatedAt: 1 },
      { id: 'parent', name: 'Parent', color: '#64748b', parentId: null, sortOrder: 0, createdAt: 1, updatedAt: 1 },
      { id: 'orphan', name: 'Orphan', color: '#64748b', parentId: 'missing', sortOrder: 0, createdAt: 1, updatedAt: 1 },
    ],
    repos: [
      { id: '100', fullName: 'octo/demo', url: 'https://github.com/octo/demo', data: repoData, tagIds: ['child'], pinned: false, favorited: false, notes: '', createdAt: 1, updatedAt: 1 },
    ],
    collections: [
      { id: 'c2', name: 'Nested', description: '', parentId: 'c1', repoIds: ['100'], createdAt: 1, updatedAt: 1 },
      { id: 'c1', name: 'Root', description: '', parentId: null, repoIds: [], createdAt: 1, updatedAt: 1 },
      { id: 'c3', name: 'Detached', description: '', parentId: 'unknown', repoIds: [], createdAt: 1, updatedAt: 1 },
    ],
    ...overrides,
  })
}

describe('GitHub library backup', () => {
  it('orders parent records before children and clears unknown parents', () => {
    const parsed = parseLibraryBackup(backup())
    expect(parsed.tags.map((tag) => tag.id)).toEqual(['parent', 'child', 'orphan'])
    expect(parsed.tags.find((tag) => tag.id === 'orphan')?.parentId).toBeNull()
    expect(parsed.collections.map((collection) => collection.id)).toEqual(['c1', 'c2', 'c3'])
    expect(parsed.collections.find((collection) => collection.id === 'c3')?.parentId).toBeNull()
    expect(parsed.repos[0].fullName).toBe('octo/demo')
  })

  it('keeps version 1 backups without collections compatible', () => {
    const parsed = parseLibraryBackup(backup({ version: 1, collections: undefined }))
    expect(parsed.version).toBe(1)
    expect(parsed.collections).toEqual([])
  })

  it('rejects invalid JSON, unsupported versions and oversized files', () => {
    expect(() => parseLibraryBackup('{')).toThrow('backup_invalid_json')
    expect(() => parseLibraryBackup(backup({ version: 3 }))).toThrow(/backup_invalid:version/)
    const huge = ' '.repeat(8 * 1024 * 1024 + 1)
    expect(() => parseLibraryBackup(huge)).toThrow('backup_too_large')
  })

  it('merge overwrites matching ids without removing existing records', () => {
    const parsed = parseLibraryBackup(backup())
    const existing: LibrarySnapshot = {
      tags: [{ id: 'old', name: 'Old', color: '#64748b', parentId: null, sortOrder: 0, createdAt: 1, updatedAt: 1 }],
      repos: [{ ...parsed.repos[0], id: '9', fullName: 'old/repo' }],
      collections: [{ id: 'old-collection', name: 'Old', description: '', parentId: null, repoIds: [], createdAt: 1, updatedAt: 1 }],
    }
    const plan = planLibraryImport(parsed, existing, 'merge')
    expect(plan.repos.map((repo) => repo.id)).toEqual(['100'])
    expect(plan.removeRepoIds).toEqual([])
    expect(plan.removeTagIds).toEqual([])
    expect(plan.removeCollectionIds).toEqual([])
  })

  it('only-new skips matching ids and repository full names', () => {
    const parsed = parseLibraryBackup(backup())
    const existing: LibrarySnapshot = {
      tags: parsed.tags.slice(0, 1),
      repos: [{ ...parsed.repos[0], id: '9' }],
      collections: parsed.collections.slice(0, 1),
    }
    const plan = planLibraryImport(parsed, existing, 'only-new')
    expect(plan.repos).toEqual([])
    expect(plan.tags.map((tag) => tag.id)).toEqual(['child', 'orphan'])
    expect(plan.collections.map((collection) => collection.id)).toEqual(['c2', 'c3'])
    expect(plan.removeRepoIds).toEqual([])
  })

  it('replace removes records missing from the backup', () => {
    const parsed = parseLibraryBackup(backup())
    const existing: LibrarySnapshot = {
      tags: [{ id: 'old', name: 'Old', color: '#64748b', parentId: null, sortOrder: 0, createdAt: 1, updatedAt: 1 }, ...parsed.tags],
      repos: [{ ...parsed.repos[0], id: '9' }, ...parsed.repos],
      collections: [...parsed.collections, { id: 'old-collection', name: 'Old', description: '', parentId: null, repoIds: [], createdAt: 1, updatedAt: 1 }],
    }
    const plan = planLibraryImport(parsed, existing, 'replace')
    expect(plan.removeTagIds).toEqual(['old'])
    expect(plan.removeRepoIds).toEqual(['9'])
    expect(plan.removeCollectionIds).toEqual(['old-collection'])
    expect(plan.repos.map((repo) => repo.id)).toEqual(['100'])
  })
})