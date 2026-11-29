import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_GIST_PREFS,
  DEFAULT_GITHUB_MIRRORS,
  DEFAULT_GITHUB_PREFS,
} from '@shared/development/github/types'
import type { PublicUser } from '@shared/types'
import { useSession } from '../src/client/store/session'
import {
  DEFAULT_LAYOUT_PREFS,
  clearGithubSessionStorage,
  clearRecentRepos,
  loadCurrentMirrorId,
  loadActiveAccountId,
  loadGistPrefs,
  loadGistViewMode,
  loadLayoutPrefs,
  loadRecentRepos,
  loadRepoPrefs,
  loadSearchHistory,
  loadSectionView,
  recordRecentRepo,
  saveCurrentMirrorId,
  saveActiveAccountId,
  saveGistPrefs,
  saveGistViewMode,
  saveLayoutPrefs,
  saveRepoPrefs,
  saveSearchHistory,
  saveSectionView,
} from '../src/client/features/development/github/prefs'

beforeEach(() => {
  useSession.setState({ user: null })
  localStorage.clear()
})

afterEach(() => {
  useSession.setState({ user: null })
  localStorage.clear()
})

describe('GitHub local preferences', () => {
  it('keeps at most eight searches', () => {
    expect(loadSearchHistory()).toEqual([])
    saveSearchHistory(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'])
    expect(loadSearchHistory()).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])
  })

  it('falls back to defaults when nothing is stored', () => {
    expect(loadRepoPrefs()).toEqual(DEFAULT_GITHUB_PREFS)
    expect(loadGistPrefs()).toEqual(DEFAULT_GIST_PREFS)
    expect(loadGistViewMode()).toBe('list')
    expect(loadCurrentMirrorId()).toBe(DEFAULT_GITHUB_MIRRORS[0]!.id)
    expect(loadLayoutPrefs()).toEqual(DEFAULT_LAYOUT_PREFS)
  })

  it('round-trips repository and gist preferences', () => {
    saveRepoPrefs({ range: 'month', sort: 'forks', order: 'asc', language: 'Rust' })
    expect(loadRepoPrefs()).toEqual({ range: 'month', sort: 'forks', order: 'asc', language: 'Rust' })
    saveGistPrefs({ sort: 'files', order: 'asc' })
    expect(loadGistPrefs()).toEqual({ sort: 'files', order: 'asc' })
    saveGistViewMode('card')
    expect(loadGistViewMode()).toBe('card')
    saveCurrentMirrorId('custom')
    expect(loadCurrentMirrorId()).toBe('custom')
  })

  it('falls back from corrupt JSON and unknown values', () => {
    localStorage.setItem('inkstone.development.github.anonymous.prefs', '{not json')
    expect(loadRepoPrefs()).toEqual(DEFAULT_GITHUB_PREFS)
    localStorage.setItem('inkstone.development.github.anonymous.prefs', JSON.stringify({
      range: 'decade',
      sort: 'created',
      order: 'sideways',
      language: 'x'.repeat(100),
    }))
    expect(loadRepoPrefs()).toEqual({
      range: DEFAULT_GITHUB_PREFS.range,
      sort: DEFAULT_GITHUB_PREFS.sort,
      order: DEFAULT_GITHUB_PREFS.order,
      language: 'x'.repeat(64),
    })
    localStorage.setItem('inkstone.development.github.anonymous.gist-prefs', JSON.stringify({ sort: 'stars', order: 'up' }))
    expect(loadGistPrefs()).toEqual(DEFAULT_GIST_PREFS)
    localStorage.setItem('inkstone.development.github.anonymous.gist-view-mode', 'grid')
    expect(loadGistViewMode()).toBe('list')
    localStorage.setItem('inkstone.development.github.anonymous.mirror', '')
    expect(loadCurrentMirrorId()).toBe(DEFAULT_GITHUB_MIRRORS[0]!.id)
  })

  it('clamps layout widths and merges patches', () => {
    saveLayoutPrefs({ sidebarWidth: 999, detailRatio: 0.9 })
    expect(loadLayoutPrefs()).toEqual({ sidebarWidth: 300, detailRatio: 0.7 })
    saveLayoutPrefs({ sidebarWidth: 100 })
    expect(loadLayoutPrefs()).toEqual({ sidebarWidth: 200, detailRatio: 0.7 })
    localStorage.setItem('inkstone.development.github.anonymous.layout', JSON.stringify({ sidebarWidth: 'wide', detailRatio: null }))
    expect(loadLayoutPrefs()).toEqual(DEFAULT_LAYOUT_PREFS)
  })

  it('keeps the most recent repositories once each, newest first', () => {
    expect(loadRecentRepos()).toEqual([])
    recordRecentRepo('owner/one', 'https://avatar/one')
    recordRecentRepo('owner/two', 'https://avatar/two')
    recordRecentRepo('OWNER/one', 'https://avatar/one')
    expect(loadRecentRepos().map((entry) => entry.fullName)).toEqual(['OWNER/one', 'owner/two'])
    for (let index = 0; index < 10; index += 1) recordRecentRepo(`owner/r${index}`, '')
    expect(loadRecentRepos()).toHaveLength(8)
    expect(loadRecentRepos()[0]?.fullName).toBe('owner/r9')
    expect(clearRecentRepos()).toEqual([])
    expect(loadRecentRepos()).toEqual([])
  })

  it('remembers the list or grid layout of apps and favourites separately', () => {
    expect(loadSectionView('apps')).toBe('list')
    expect(loadSectionView('favorites')).toBe('list')
    saveSectionView('apps', 'grid')
    expect(loadSectionView('apps')).toBe('grid')
    expect(loadSectionView('favorites')).toBe('list')
    saveSectionView('favorites', 'grid')
    expect(loadSectionView('favorites')).toBe('grid')
    localStorage.setItem('inkstone.development.github.anonymous.store-view.apps', 'table')
    expect(loadSectionView('apps')).toBe('list')
  })

  it('keeps private preferences scoped to the signed-in application user', () => {
    useSession.setState({ user: { id: 'user-a' } as PublicUser })
    saveSearchHistory(['private/a'])
    saveActiveAccountId('account-a')
    useSession.setState({ user: { id: 'user-b' } as PublicUser })
    expect(loadSearchHistory()).toEqual([])
    expect(loadActiveAccountId()).toBeNull()
    saveSearchHistory(['private/b'])
    useSession.setState({ user: { id: 'user-a' } as PublicUser })
    expect(loadSearchHistory()).toEqual(['private/a'])
    expect(loadActiveAccountId()).toBe('account-a')
  })

  it('clears every GitHub preference when the application account changes', () => {
    saveSearchHistory(['private/repo'])
    recordRecentRepo('private/repo', '')
    saveActiveAccountId('account')
    saveRepoPrefs({ range: 'month', sort: 'forks', order: 'asc', language: 'Rust' })
    localStorage.setItem('inkstone.unrelated', 'keep')
    clearGithubSessionStorage()
    expect(loadSearchHistory()).toEqual([])
    expect(loadRecentRepos()).toEqual([])
    expect(loadRepoPrefs()).toEqual(DEFAULT_GITHUB_PREFS)
    expect(localStorage.getItem('inkstone.unrelated')).toBe('keep')
    expect(localStorage.getItem('inkstone.development.github.anonymous.account')).toBeNull()
  })
})
