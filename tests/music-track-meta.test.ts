// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { parseStoredMusicProviderMeta, sanitizeMusicProviderMeta, stringifyMusicProviderMeta } from '../src/shared/music/provider-meta'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { MusicStore } from '../src/worker/music/store'
import { readBackupMusic, applyBackupMusic } from '../src/worker/music/backup'
import { makeD1 } from './doubles/d1-sqlite'

const USER = 'u1'
let sqlite: DatabaseSync
let db: D1Database
let store: MusicStore

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
  store = new MusicStore(db, USER)
})

describe('music provider metadata', () => {
  it('whitelists stable ids and drops unknown or oversized values', () => {
    expect(sanitizeMusicProviderMeta({
      mediaMid: ' 003abc ',
      albumAudioId: '123',
      pay: 1.9,
      vip: true,
      token: 'secret',
      coverUrl: 'https://example.com/signed',
    })).toEqual({ mediaMid: '003abc', albumAudioId: '123', pay: 1, vip: true })
    expect(sanitizeMusicProviderMeta({ token: 'secret' })).toBeUndefined()
    expect(sanitizeMusicProviderMeta({ mediaMid: 'x'.repeat(2048) })?.mediaMid).toHaveLength(256)
    expect(parseStoredMusicProviderMeta('{broken')).toBeUndefined()
    expect(stringifyMusicProviderMeta(undefined)).toBe('{}')
  })

  it('persists fee and provider metadata without overwriting them on metadata edits', async () => {
    const [saved] = await store.upsertTracks([{
      provider: 'netease',
      providerId: '1001',
      title: 'Track',
      fee: 1,
      providerMeta: { mediaMid: '003abc', pay: 1, vip: true },
    }])
    expect(saved?.fee).toBe(1)
    expect(saved?.providerMeta).toEqual({ mediaMid: '003abc', pay: 1, vip: true })

    const updated = await store.updateTrackMetadata(saved!.id, { title: 'Renamed' })
    expect(updated?.fee).toBe(1)
    expect(updated?.providerMeta).toEqual({ mediaMid: '003abc', pay: 1, vip: true })

    const snapshot = await store.upsertTrack({
      provider: 'netease',
      providerId: '1001',
      title: 'Renamed again',
      updatedAt: 0,
    })
    expect(snapshot.fee).toBe(1)
    expect(snapshot.providerMeta?.mediaMid).toBe('003abc')
  })

  it('round-trips fee and provider metadata through a backup', async () => {
    await store.upsertTracks([{
      provider: 'netease',
      providerId: '2002',
      title: 'VIP track',
      fee: 1,
      providerMeta: { mediaMid: 'mid-1', albumMid: 'album-1' },
    }])
    const exported = await readBackupMusic(db, USER)
    expect(exported).not.toBeNull()
    const document = JSON.parse(exported!) as { tracks: Array<{ id: string; fee?: number; providerMeta?: Record<string, unknown> }> }
    expect(document.tracks[0]?.fee).toBe(1)
    expect(document.tracks[0]?.providerMeta).toEqual({ mediaMid: 'mid-1', albumMid: 'album-1' })
    const otherSqlite = new DatabaseSync(':memory:')
    for (const statement of SCHEMA_STATEMENTS) otherSqlite.exec(statement)
    const otherDb = makeD1(otherSqlite)
    await applyBackupMusic(otherDb, 'u2', exported!)
    const restored = await new MusicStore(otherDb, 'u2').getTrack(document.tracks[0]!.id)
    expect(restored?.fee).toBe(1)
    expect(restored?.providerMeta?.mediaMid).toBe('mid-1')
  })
})