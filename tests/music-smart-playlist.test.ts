// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MUSIC_SCHEMA_STATEMENTS } from '../src/worker/music/schema'
import { MusicSmartPlaylistStore } from '../src/worker/music/smart-playlist-store'
import { makeD1 } from './doubles/d1-sqlite'
import type { MusicTrack } from '../src/shared/music/model'
import { evaluateSmartPlaylist } from '../src/client/features/music/smart-playlists'

let sqlite: DatabaseSync
let store: MusicSmartPlaylistStore

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of MUSIC_SCHEMA_STATEMENTS) sqlite.exec(statement)
  store = new MusicSmartPlaylistStore(makeD1(sqlite), 'u1')
})

afterEach(() => sqlite.close())

describe('smart playlist evaluation', () => {
  it('filters by source, keyword and favourites before sorting', () => {
    const base: MusicTrack = {
      id: 'a', provider: 'upload', providerId: 'a', kind: 'song', title: 'Rain', artists: [{ id: 'x', name: 'Artist' }],
      album: 'Album', albumId: '', coverUrl: '', coverKey: '', durationMs: 200_000, format: 'mp3', bitrate: null,
      size: 100, sha256: '', r2Key: null, source: 'upload', sourceQuality: '', createdAt: 0, updatedAt: 1,
    }
    const tracks = [base, { ...base, id: 'b', title: 'Sun', updatedAt: 2 }, { ...base, id: 'c', source: 'webdav', title: 'Rain webdav' }]
    const result = evaluateSmartPlaylist(tracks, { query: 'rain', source: 'upload', favoritesOnly: true, sort: 'duration' }, new Set(['a']))
    expect(result.map((track) => track.id)).toEqual(['a'])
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
