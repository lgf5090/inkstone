// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { MUSIC_SCHEMA_STATEMENTS } from '../src/worker/music/schema'
import { MusicStore } from '../src/worker/music/store'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync
let store: MusicStore

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of MUSIC_SCHEMA_STATEMENTS) sqlite.exec(statement)
  store = new MusicStore(makeD1(sqlite), '0123456789abcdefghjkmnpqrs')
})

describe('music track merge conflicts', () => {
  it('keeps the keeper download, drops duplicate rows and reindexes playlist positions', async () => {
    const keeper = await store.upsertTrack({ provider: 'netease', providerId: '1', title: 'Keep', artists: [] })
    const duplicate = await store.upsertTrack({ provider: 'netease', providerId: '2', title: 'Dup', artists: [] })
    const other = await store.upsertTrack({ provider: 'netease', providerId: '3', title: 'Other', artists: [] })
    const user = store.userId
    const now = Date.now()
    for (const [id, trackId] of [['0123456789abcdefghjkmnpqra', keeper.id], ['0123456789abcdefghjkmnpqrb', duplicate.id]] as const) {
      sqlite.prepare(
        `INSERT INTO music_download (user_id, id, track_id, quality, format, status, created_at, updated_at)
         VALUES (?, ?, ?, 'exhigh', 'auto', 'failed', ?, ?)`,
      ).run(user, id, trackId, now, now)
    }
    sqlite.prepare(`INSERT INTO music_playlist (user_id, id, name, kind, sort_order, created_at, updated_at)
      VALUES (?, '0123456789abcdefghjkmnpqrc', 'List', 'user', 0, ?, ?)`).run(user, now, now)
    const playlistId = '0123456789abcdefghjkmnpqrc'
    for (const [trackId, position] of [[keeper.id, 0], [duplicate.id, 1], [other.id, 2]] as const) {
      sqlite.prepare(
        `INSERT INTO music_playlist_item (user_id, playlist_id, track_id, position, added_at) VALUES (?, ?, ?, ?, ?)`,
      ).run(user, playlistId, trackId, position, now)
    }

    await expect(store.mergeTracks(keeper.id, [duplicate.id])).resolves.toMatchObject({ removed: [duplicate.id] })

    const downloads = sqlite.prepare(`SELECT track_id FROM music_download WHERE user_id = ?`).all(user) as Array<{ track_id: string }>
    expect(downloads.map((row) => row.track_id)).toEqual([keeper.id])
    const items = sqlite.prepare(
      `SELECT track_id, position FROM music_playlist_item WHERE user_id = ? ORDER BY position`,
    ).all(user) as Array<{ track_id: string; position: number }>
    expect(items).toEqual([
      { track_id: keeper.id, position: 0 },
      { track_id: other.id, position: 1 },
    ])
  })
})