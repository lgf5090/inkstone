// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { MUSIC_SCHEMA_STATEMENTS } from '../src/worker/music/schema'
import { MusicStore } from '../src/worker/music/store'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync
let store: MusicStore
const USER = '0123456789abcdefghjkmnpqrs'

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of MUSIC_SCHEMA_STATEMENTS) sqlite.exec(statement)
  store = new MusicStore(makeD1(sqlite), USER)
})

describe('music consistency boundaries', () => {
  it('excludes soft-deleted tracks from playlist counts', async () => {
    const live = await store.upsertTrack({ provider: 'netease', providerId: '1', title: 'Live', artists: [] })
    const gone = await store.upsertTrack({ provider: 'netease', providerId: '2', title: 'Gone', artists: [] })
    const playlist = await store.createPlaylist({ name: 'Mix' })
    await store.addPlaylistItems(playlist.id, [live.id, gone.id])
    await store.deleteTrack(gone.id)
    const listed = await store.listPlaylists()
    expect(listed.find((item) => item.id === playlist.id)?.trackCount).toBe(1)
    expect((await store.getPlaylist(playlist.id))?.trackCount).toBe(1)
  })

  it('rejects stale settings and playlist revisions with 409 conflict', async () => {
    await store.saveSettings((await import('../src/shared/music/model')).DEFAULT_MUSIC_SETTINGS)
    const updatedAt = await store.getSettingsUpdatedAt()
    const settings = (await import('../src/shared/music/model')).DEFAULT_MUSIC_SETTINGS
    await expect(store.saveSettings({ ...settings, autoPlay: !settings.autoPlay }, updatedAt ?? 0))
      .resolves.toMatchObject({})
    await expect(store.saveSettings(settings, updatedAt ?? 0)).rejects.toMatchObject({ status: 409 })

    const playlist = await store.createPlaylist({ name: 'Mix' })
    await expect(store.updatePlaylist(playlist.id, { name: 'Next' }, playlist.updatedAt + 99))
      .rejects.toMatchObject({ status: 409 })
    await expect(store.updatePlaylist(playlist.id, { name: 'Next' }, playlist.updatedAt))
      .resolves.toMatchObject({ name: 'Next' })
  })
})