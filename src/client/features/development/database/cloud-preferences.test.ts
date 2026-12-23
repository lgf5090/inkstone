// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { useSession } from '../../../store/session'
import { applyServerPreferences, collectLocalPreferences, isSyncablePreferenceKey } from './cloud-preferences'
import { writeJsonPreference } from './preferences'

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
})

describe('database preference cloud sync', () => {
  it('collects only whitelisted database preferences for the signed-in user', () => {
    signIn('alice')
    writeJsonPreference('inkstone.development.database.connection-metadata.v1', { c1: { group: 'prod' } })
    writeJsonPreference('inkstone.development.database.diagram.v1.c1', { users: { x: 1, y: 2 } })
    writeJsonPreference('inkstone.development.database.session.saved:c1', { tabs: [] })
    localStorage.setItem('unrelated', 'value')
    expect(isSyncablePreferenceKey('inkstone.development.database.table-view.c1:users')).toBe(true)
    expect(isSyncablePreferenceKey('inkstone.development.database.session.saved:c1')).toBe(false)
    const collected = collectLocalPreferences()
    expect(Object.keys(collected).sort()).toEqual([
      'inkstone.development.database.connection-metadata.v1',
      'inkstone.development.database.diagram.v1.c1',
    ])
  })

  it('replaces local synced preferences with server values and ignores unknown keys', () => {
    signIn('alice')
    writeJsonPreference('inkstone.development.database.layout', { sidebarWidth: 300 })
    applyServerPreferences({
      'inkstone.development.database.layout': '{"sidebarWidth":200}',
      'inkstone.development.database.connection-metadata.v1': '{"c1":{"group":"team"}}',
      'evil.key': '{}',
    })
    expect(JSON.parse(localStorage.getItem('user:alice:inkstone.development.database.layout') ?? '{}')).toEqual({ sidebarWidth: 200 })
    expect(localStorage.getItem('user:alice:evil.key')).toBeNull()
    expect(localStorage.getItem('user:alice:inkstone.development.database.connection-metadata.v1')).toContain('team')
  })
})