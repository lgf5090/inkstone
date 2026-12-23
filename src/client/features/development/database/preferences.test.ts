// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useSession } from '../../../store/session'
import { preferenceStorageKey, readJsonPreference, readTextPreference, removePreference, writeJsonPreference, writeTextPreference } from './preferences'

function signIn(id: string | null): void {
  useSession.setState({
    user: id
      ? { id, login: id, name: id, avatarUrl: '', role: 'member', createdAt: 1, username: id }
      : null,
  })
}

afterEach(() => {
  signIn(null)
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('database preferences', () => {
  it('round-trips text and JSON values under the existing keys', () => {
    writeTextPreference('text', '13')
    writeJsonPreference('json', { enabled: true, count: 2 })

    expect(readTextPreference('text')).toBe('13')
    expect(readJsonPreference('json', {})).toEqual({ enabled: true, count: 2 })
  })

  it('returns the fallback for missing or invalid JSON', () => {
    expect(readJsonPreference('missing', ['fallback'])).toEqual(['fallback'])
    localStorage.setItem('broken', '{')
    expect(readJsonPreference('broken', ['fallback'])).toEqual(['fallback'])
  })

  it('does not throw when browser storage rejects a write', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    expect(() => writeJsonPreference('json', { value: 1 })).not.toThrow()
  })

  it('isolates saved queries and metadata between signed-in accounts', () => {
    signIn('alice')
    writeJsonPreference('inkstone.development.database.saved.c1', [{ sql: 'SELECT 1' }])
    const aliceKey = preferenceStorageKey('inkstone.development.database.saved.c1')
    expect(aliceKey).toBe('user:alice:inkstone.development.database.saved.c1')
    expect(localStorage.getItem('user:alice:inkstone.development.database.saved.c1')).toContain('SELECT 1')

    signIn('bob')
    expect(readJsonPreference('inkstone.development.database.saved.c1', [])).toEqual([])
    writeJsonPreference('inkstone.development.database.saved.c1', [{ sql: 'SELECT 2' }])

    signIn('alice')
    expect(readJsonPreference('inkstone.development.database.saved.c1', [])).toEqual([{ sql: 'SELECT 1' }])
    removePreference('inkstone.development.database.saved.c1')
    expect(readJsonPreference('inkstone.development.database.saved.c1', [])).toEqual([])
    expect(localStorage.getItem('user:bob:inkstone.development.database.saved.c1')).toContain('SELECT 2')
  })
})
