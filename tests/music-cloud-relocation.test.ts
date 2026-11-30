// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { musicTrackKey, musicWebdavProviderId } from '../src/shared/music/model'
import type { Env } from '../src/worker/env'
import { relocateCloudTrack } from '../src/worker/music/cloud-relocation'
import { MUSIC_SCHEMA_STATEMENTS } from '../src/worker/music/schema'
import { MusicStore } from '../src/worker/music/store'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const USER = '0123456789abcdefghjkmnpqrs'
const TARGET = 't'.repeat(26)
const OLD_PATH = 'Album/song.mp3'
const NEW_PATH = 'Favorites/song.mp3'
const OLD_ID = musicWebdavProviderId(TARGET, OLD_PATH)
const NEW_ID = musicWebdavProviderId(TARGET, NEW_PATH)
const OLD_KEY = musicTrackKey('webdav', OLD_ID)
const NEW_KEY = musicTrackKey('webdav', NEW_ID)

let sqlite: DatabaseSync
let env: Env
let store: MusicStore
let trackId: string

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of MUSIC_SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = testBindings(makeD1(sqlite))
  store = new MusicStore(env.DB, USER)
  const track = await store.upsertTrack({
    provider: 'webdav', providerId: OLD_ID, kind: 'song', title: 'Song',
    artists: [{ id: 'artist', name: 'Artist' }], album: 'Album', albumId: 'album',
  })
  trackId = track.id
  await store.saveLyric({ trackKey: OLD_KEY, source: 'embedded', lrc: '[00:01]Hello' })
  await store.putAiLyric({ trackKey: OLD_KEY, kind: 'translation', lang: 'zh-CN', sourceHash: 'hash', payload: '你好' })
  await store.saveSourceOverride({ trackKey: OLD_KEY, source: 'official', config: { quality: 'flac' } })
})

afterEach(() => {
  sqlite.close()
})

describe('cloud track relocation', () => {
  it('keeps the track id and moves every derived reference atomically', async () => {
    const moveRemote = vi.fn(async () => true)
    const track = await relocateCloudTrack(env, USER, { trackId, fromPath: OLD_PATH, toPath: NEW_PATH }, moveRemote)

    expect(track).toMatchObject({ id: trackId, providerId: NEW_ID })
    expect(moveRemote).toHaveBeenCalledWith(OLD_PATH, NEW_PATH)
    expect(await store.getLyric(OLD_KEY)).toBeNull()
    expect(await store.getLyric(NEW_KEY)).toMatchObject({ lrc: '[00:01]Hello' })
    expect(await store.getAiLyric(OLD_KEY, 'translation', 'zh-CN')).toBeNull()
    expect(await store.getAiLyric(NEW_KEY, 'translation', 'zh-CN')).toMatchObject({ payload: '你好' })
    expect(await store.getSourceOverride(OLD_KEY)).toBeNull()
    expect(await store.getSourceOverride(NEW_KEY)).toMatchObject({ source: 'official', config: { quality: 'flac' } })
  })

  it('compensates the remote move when a derived reference conflicts', async () => {
    await store.saveLyric({ trackKey: NEW_KEY, source: 'embedded', lrc: 'existing' })
    const moveRemote = vi.fn(async () => true)

    await expect(relocateCloudTrack(env, USER, { trackId, fromPath: OLD_PATH, toPath: NEW_PATH }, moveRemote))
      .rejects.toMatchObject({ status: 502, code: 'music_relocation_failed' })
    expect(moveRemote.mock.calls).toEqual([[OLD_PATH, NEW_PATH], [NEW_PATH, OLD_PATH]])
    expect(await store.getTrack(trackId)).toMatchObject({ providerId: OLD_ID })
    expect(await store.getLyric(OLD_KEY)).toMatchObject({ lrc: '[00:01]Hello' })
  })

  it('rejects stale source paths and other accounts before touching the remote file', async () => {
    const moveRemote = vi.fn(async () => true)
    await expect(relocateCloudTrack(env, USER, { trackId, fromPath: 'Wrong/song.mp3', toPath: NEW_PATH }, moveRemote))
      .rejects.toMatchObject({ status: 409 })
    await expect(relocateCloudTrack(env, 'z'.repeat(26), { trackId, fromPath: OLD_PATH, toPath: NEW_PATH }, moveRemote))
      .rejects.toMatchObject({ status: 404 })
    expect(moveRemote).not.toHaveBeenCalled()
  })
})
