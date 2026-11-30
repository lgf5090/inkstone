// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MUSIC_SCHEMA_STATEMENTS } from '../src/worker/music/schema'
import { MusicPodcastProgressStore } from '../src/worker/music/podcast-progress-store'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync
let store: MusicPodcastProgressStore

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of MUSIC_SCHEMA_STATEMENTS) sqlite.exec(statement)
  store = new MusicPodcastProgressStore(makeD1(sqlite), 'u1')
})

afterEach(() => sqlite.close())

describe('podcast progress store', () => {
  it('upserts one progress row per programme and account', async () => {
    expect(await store.get('episode-1')).toBeNull()
    await store.save('episode-1', 1_000, 60_000)
    await store.save('episode-1', 2_000, 60_000)
    expect(await store.get('episode-1')).toMatchObject({ programId: 'episode-1', positionMs: 2_000, durationMs: 60_000 })
    await store.save('episode-1', 59_500, 60_000)
    expect(await store.get('episode-1')).toMatchObject({ positionMs: 59_500, listened: true })
    expect(sqlite.prepare(`SELECT COUNT(*) AS count FROM music_podcast_progress`).get()).toEqual({ count: 1 })
    const other = new MusicPodcastProgressStore(makeD1(sqlite), 'u2')
    expect(await other.get('episode-1')).toBeNull()
  })
})
