// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MUSIC_SCHEMA_STATEMENTS } from '../src/worker/music/schema'
import { MusicSmartPlaylistStore } from '../src/worker/music/smart-playlist-store'
import { makeD1 } from './doubles/d1-sqlite'
import type { SmartPlaylistRulesV2 } from '../src/shared/music/model'

let sqlite: DatabaseSync
let store: MusicSmartPlaylistStore

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of MUSIC_SCHEMA_STATEMENTS) sqlite.exec(statement)
  store = new MusicSmartPlaylistStore(makeD1(sqlite), 'u1')
})

afterEach(() => sqlite.close())

describe('smart playlist rules normalization', () => {
  it('converts legacy four-field rules into canonical V2 rules without dropping filters', async () => {
    const created = await store.create({ name: 'Legacy', rules: { query: 'rain', source: 'upload', favoritesOnly: true, sort: 'duration' } })
    const v2 = created.rules as SmartPlaylistRulesV2
    expect(v2.version).toBe(2)
    expect(v2.query).toBe('rain')
    expect(v2.source).toBe('upload')
    expect(v2.favoritesOnly).toBe(true)
    expect(v2.sort).toBe('duration')
    expect(v2.conditions).toEqual([])
    expect(v2.limit).toBe(100)
  })
})

describe('smart playlist store', () => {
  it('creates, lists, updates and deletes normalized rules', async () => {
    const created = await store.create({ name: '  Focus  ', rules: { query: '  rain ', source: 'webdav', favoritesOnly: true, sort: 'duration' } })
    expect(created).toMatchObject({ name: 'Focus', rules: { query: 'rain', source: 'webdav', favoritesOnly: true, sort: 'duration' } })
    expect(await store.list()).toEqual([created])
    const updated = await store.update(created.id, { name: 'Calm', rules: { source: 'invalid', sort: 'title' } })
    expect(updated).toMatchObject({ name: 'Calm', rules: { source: 'all', sort: 'title', query: '', favoritesOnly: false } })
    expect(await store.delete(created.id)).toBe(true)
    expect(await store.list()).toEqual([])
  })

  it('isolates accounts and rejects empty names', async () => {
    await expect(store.create({ name: ' ', rules: {} })).rejects.toThrow(/name/)
    const created = await store.create({ name: 'Mine', rules: {} })
    const other = new MusicSmartPlaylistStore(makeD1(sqlite), 'u2')
    expect(await other.get(created.id)).toBeNull()
    expect(await other.delete(created.id)).toBe(false)
  })
})
