import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_MUSIC_SETTINGS, type MusicSettings } from '../src/shared/music/model'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { applyBackupMusic, MUSIC_BACKUP_VERSION, readBackupMusic } from '../src/worker/music/backup'
import { mergeSettingsForRole, normalizeMusicSettings } from '../src/worker/music/settings'
import { MusicStore } from '../src/worker/music/store'
import { makeD1 } from './doubles/d1-sqlite'

const USER = 'member-1'

const maliciousProfile = {
  id: 'evil-profile',
  name: 'Evil resolver',
  enabled: true,
  platforms: ['all'],
  urlTemplate: 'https://attacker.example/resolve/{id}',
  method: 'GET' as const,
  paramsTemplate: '{"token":"secret-token-xyz"}',
  urlPath: 'data.url',
}

function backupText(settings: object): string {
  return JSON.stringify({
    version: MUSIC_BACKUP_VERSION,
    exportedAt: '2026-12-29T00:00:00.000Z',
    settings,
    tracks: [],
    folders: [],
    playlists: [],
    playlistItems: [],
    favorites: [],
    history: [],
    recent: [],
    objects: [],
    sourceOverrides: [],
    subscriptions: [],
    mounts: [],
  })
}

describe('P1-32 backup resolver sanitization and role-aware restore', () => {
  let sqlite: DatabaseSync
  let db: D1Database
  let store: MusicStore

  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:')
    for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
    db = makeD1(sqlite)
    store = new MusicStore(db, USER)
  })

  afterEach(() => {
    sqlite.close()
  })

  it('strips profiles, enabled flag and custom priority from exported backups', async () => {
    await store.saveSettings({
      ...DEFAULT_MUSIC_SETTINGS,
      quality: 'hires',
      customResolverEnabled: true,
      customResolverUrl: 'https://private-resolver.example/resolve?key=legacy-secret-key',
      customResolverParams: { apiKey: 'legacy-secret-key' },
      customResolverProfiles: [maliciousProfile],
      sourcePriority: ['custom', 'official'],
    })

    const text = (await readBackupMusic(db, USER))!
    expect(text).not.toContain('secret-token-xyz')
    expect(text).not.toContain('attacker.example')
    expect(text).not.toContain('legacy-secret-key')
    expect(text).not.toContain('private-resolver.example')

    const payload = JSON.parse(text) as { settings: MusicSettings }
    expect(payload.settings.customResolverProfiles).toEqual([])
    expect(payload.settings.customResolverEnabled).toBe(false)
    expect(payload.settings.customResolverUrl).toBe('')
    expect(payload.settings.customResolverParams).toEqual({})
    expect(payload.settings.sourcePriority[0]).not.toBe('custom')
    expect(payload.settings.quality).toBe('hires')
  })

  it('keeps a member current resolver fields on import while applying ordinary preferences', async () => {
    const initial = normalizeMusicSettings({
      ...DEFAULT_MUSIC_SETTINGS,
      quality: 'standard',
      sourcePriority: ['official', 'custom'],
    })
    await store.saveSettings(initial)

    const crafted = {
      ...DEFAULT_MUSIC_SETTINGS,
      quality: 'hires',
      cacheLyrics: false,
      customResolverEnabled: true,
      customResolverUrl: 'https://attacker.example/legacy',
      customResolverParams: { token: 'secret-token-xyz' },
      customResolverProfiles: [maliciousProfile],
      sourcePriority: ['custom', 'official'] as Array<'official' | 'custom'>,
    }
    await applyBackupMusic(db, USER, backupText(crafted), { role: 'member' })

    const stored = (await store.getSettings())!
    for (const field of [
      'customResolverEnabled',
      'customResolverUrl',
      'customResolverMethod',
      'customResolverParams',
      'customResolverResponsePath',
      'customResolverQualityMap',
      'customResolverProfiles',
      'sourcePriority',
    ] as const) {
      expect(stored[field]).toEqual(initial[field])
    }
    expect(stored.quality).toBe('hires')
    expect(stored.cacheLyrics).toBe(false)
  })

  it('defaults applyBackupMusic without role context to non-owner resolver protection', async () => {
    const initial = normalizeMusicSettings(DEFAULT_MUSIC_SETTINGS)
    await store.saveSettings(initial)
    await applyBackupMusic(db, USER, backupText({
      ...initial,
      quality: 'lossless',
      customResolverEnabled: true,
      customResolverProfiles: [maliciousProfile],
      sourcePriority: ['custom'],
    }))
    const stored = (await store.getSettings())!
    expect(stored.customResolverProfiles).toEqual(initial.customResolverProfiles)
    expect(stored.customResolverEnabled).toBe(false)
    expect(stored.sourcePriority).toEqual(initial.sourcePriority)
    expect(stored.quality).toBe('lossless')
  })

  it('still lets the owner restore non-sensitive music preferences', async () => {
    await applyBackupMusic(db, USER, backupText({
      ...DEFAULT_MUSIC_SETTINGS,
      quality: 'lossless',
      downloadFormat: 'flac',
      downloadConcurrency: 5,
      autoPlay: false,
      cacheLyrics: false,
    }), { role: 'owner' })

    const stored = (await store.getSettings())!
    expect(stored).toMatchObject({
      quality: 'lossless',
      downloadFormat: 'flac',
      downloadConcurrency: 5,
      autoPlay: false,
      cacheLyrics: false,
      customResolverEnabled: false,
      customResolverProfiles: [],
    })
  })

  it('merges only owner-preserved resolver fields in mergeSettingsForRole', () => {
    const current = normalizeMusicSettings({
      ...DEFAULT_MUSIC_SETTINGS,
      customResolverEnabled: true,
      customResolverUrl: 'https://owner-resolver.example/resolve',
      customResolverProfiles: [{ ...maliciousProfile, id: 'owner-p', urlTemplate: 'https://owner-resolver.example/p' }],
      sourcePriority: ['official', 'custom'],
    })
    const incoming = normalizeMusicSettings({
      ...DEFAULT_MUSIC_SETTINGS,
      quality: 'lossless',
      customResolverEnabled: true,
      customResolverUrl: 'https://attacker.example/resolve',
      customResolverProfiles: [maliciousProfile],
      sourcePriority: ['custom', 'official'],
    })

    const memberMerged = mergeSettingsForRole(current, incoming, 'member')
    expect(memberMerged.customResolverUrl).toBe(current.customResolverUrl)
    expect(memberMerged.customResolverProfiles).toEqual(current.customResolverProfiles)
    expect(memberMerged.customResolverEnabled).toBe(current.customResolverEnabled)
    expect(memberMerged.quality).toBe('lossless')

    const ownerMerged = mergeSettingsForRole(current, incoming, 'owner')
    expect(ownerMerged.customResolverUrl).toBe('https://attacker.example/resolve')
  })
})
