import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { CredentialVault } from '../src/worker/durable/credential-vault'
import type { AppBindings, Env } from '../src/worker/env'
import { MusicStore } from '../src/worker/music/store'
import { createSubsonicToken } from '../src/worker/music/subsonic-auth'
import { md5Hex } from '../src/worker/music/providers/md5'
import { subsonicRoutes } from '../src/worker/routes/subsonic'
import { musicTrackKey } from '../src/shared/music/model'
import { testBindings, testDurableObjectNamespace, testR2Bucket } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const OWNER = '0123456789abcdefghjkmnpqrs'
const OTHER = 'b23456789abcdefghjkmnpqrs0'
const AUDIO = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 1, 2, 3, 4, 5, 6, 7])
const VARIANT_AUDIO = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 9, 9, 9, 9])
const COVER = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9])

function fakeVaultState(backing: Map<string, unknown>): DurableObjectState {
  return {
    storage: {
      async get(key: string) { return backing.get(key) },
      async put(key: string, value: unknown) { backing.set(key, value) },
      async delete(key: string) { backing.delete(key) },
    },
    async blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T> { return await fn() },
  } as unknown as DurableObjectState
}

let sqlite: DatabaseSync
let db: D1Database
let env: Env
let app: Hono<AppBindings>
let token: string
let otherToken: string
let track1Id: string
let track2Id: string
let track3Id: string
let otherTrackId: string
let playlistId: string
const vaultBacking = new Map<string, unknown>()

function insertUser(id: string, username: string): void {
  sqlite.prepare(
    `INSERT INTO users (id, username, password_hash, login, name, avatar_url, role, settings, created_at, last_seen_at)
     VALUES (?, ?, 'hash', ?, '', '', 'owner', '{}', 1, 1)`,
  ).run(id, username, username)
}

function authParams(extra: Record<string, string | string[]> = {}): URLSearchParams {
  const params = new URLSearchParams({ u: 'owner', t: md5Hex(`${token}salt`), s: 'salt', v: '1.16.1', c: 'test' })
  for (const [key, value] of Object.entries(extra)) {
    if (Array.isArray(value)) for (const item of value) params.append(key, item)
    else params.set(key, value)
  }
  return params
}

async function request(
  method: string,
  extra: Record<string, string | string[]> = {},
  options: { format?: 'json' | 'xml' | null; headerToken?: string; params?: URLSearchParams; headers?: Record<string, string> } = {},
): Promise<Response> {
  const params = options.params ?? authParams(extra)
  if (options.format !== null && !params.has('f')) params.set('f', options.format ?? 'json')
  const path = methodsWithSuffix.has(method) ? `${method}.view` : method
  const headers: Record<string, string> = { ...(options.headers ?? {}) }
  if (options.headerToken) headers.Authorization = `Bearer ${options.headerToken}`
  return app.fetch(new Request(`http://localhost/api/subsonic/rest/${path}?${params.toString()}`, { headers }), env)
}

const methodsWithSuffix = new Set(['ping', 'getMusicFolders'])

async function jsonBody(response: Response): Promise<Record<string, any>> {
  const body = await response.json() as { 'subsonic-response': Record<string, any> }
  return body['subsonic-response']!
}

async function seedTrack(input: {
  store: MusicStore
  providerId: string
  title: string
  artist: string
  album: string
  format?: string
  r2Key: string
  coverKey?: string
  trackNo?: number
  year?: number
  genre?: string
  durationMs?: number
}): Promise<string> {
  const track = await input.store.upsertTrack({
    provider: 'upload',
    providerId: input.providerId,
    kind: 'song',
    title: input.title,
    artists: [{ id: '', name: input.artist }],
    album: input.album,
    coverUrl: '',
    ...(input.coverKey ? { coverKey: input.coverKey } : {}),
    durationMs: input.durationMs ?? 200_000,
    format: input.format ?? 'mp3',
    bitrate: 320_000,
    size: AUDIO.byteLength,
    r2Key: input.r2Key,
    ...(input.trackNo ? { trackNo: input.trackNo } : {}),
    ...(input.year ? { year: input.year } : {}),
    ...(input.genre ? { genre: input.genre } : {}),
  })
  await env.FILES!.put(input.r2Key, AUDIO, { httpMetadata: { contentType: 'audio/mpeg' } })
  if (input.coverKey) await env.FILES!.put(input.coverKey, COVER, { httpMetadata: { contentType: 'image/jpeg' } })
  return track.id
}

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
  vaultBacking.clear()
  env = testBindings(db, {
    FILES: testR2Bucket(),
    DO_AUTH_KEY: 'test-internal-key',
    CREDENTIAL_VAULT: testDurableObjectNamespace(async (request) => (
      new CredentialVault(fakeVaultState(vaultBacking), env).fetch(request)
    )),
  })
  app = new Hono<AppBindings>()
  app.onError((error, c) => errorResponse(c, error))
  app.route('/api/subsonic', subsonicRoutes)

  insertUser(OWNER, 'owner')
  insertUser(OTHER, 'other')
  token = (await createSubsonicToken(env, OWNER, 'Phone')).token
  otherToken = (await createSubsonicToken(env, OTHER, 'Other phone')).token

  const ownerStore = new MusicStore(db, OWNER)
  track1Id = await seedTrack({
    store: ownerStore,
    providerId: 'upload-1',
    title: 'Sun & Moon <Live>',
    artist: 'A & B',
    album: 'Album "One"',
    r2Key: `music/mp3/${OWNER}/t1.mp3`,
    coverKey: `music/covers/${OWNER}/t1.jpg`,
    trackNo: 1,
    year: 2020,
    genre: 'Rock',
  })
  track2Id = await seedTrack({
    store: ownerStore,
    providerId: 'upload-2',
    title: 'Second Song',
    artist: 'A & B',
    album: 'Album "One"',
    r2Key: `music/mp3/${OWNER}/t2.mp3`,
    trackNo: 2,
    year: 2021,
    genre: 'Pop',
  })
  track3Id = await seedTrack({
    store: ownerStore,
    providerId: 'upload-3',
    title: 'Other Album Track',
    artist: 'Another Artist',
    album: 'Different Album',
    r2Key: `music/mp3/${OWNER}/t3.flac`,
    format: 'flac',
    year: 2018,
    genre: 'Jazz',
  })
  otherTrackId = await seedTrack({
    store: new MusicStore(db, OTHER),
    providerId: 'other-1',
    title: 'Other User Track',
    artist: 'Other Artist',
    album: 'Private Album',
    r2Key: `music/mp3/${OTHER}/other.mp3`,
    coverKey: `music/covers/${OTHER}/other.jpg`,
  })
  await ownerStore.addFavorite(track1Id)
  await ownerStore.saveLyric({
    trackKey: musicTrackKey('upload', 'upload-1'),
    source: 'manual',
    lrc: '[00:01.00]Hello & <World>\n[00:03.50]Second line',
  })
  const playlist = await ownerStore.createPlaylist({ name: 'Road & Trip', description: 'desc' })
  playlistId = playlist.id
  await ownerStore.addPlaylistItem(playlistId, track1Id)
})

afterEach(() => {
  sqlite.close()
})

describe('OpenSubsonic authentication and protocol envelope', () => {
  it('supports standard u/t/s XML and f=json envelopes with strict XML escaping', async () => {
    const xmlPing = await request('ping', {}, { format: null })
    expect(xmlPing.headers.get('content-type')).toContain('application/xml')
    const xmlText = await xmlPing.text()
    expect(xmlText).toContain('<subsonic-response')
    expect(xmlText).toContain('status="ok"')
    expect(xmlText).toContain('openSubsonic="true"')

    const jsonPing = await jsonBody(await request('ping'))
    expect(jsonPing).toMatchObject({ status: 'ok', version: '1.16.1', type: 'inkstone', openSubsonic: true })

    const searchXml = await (await request('search3', { query: 'Sun' }, { format: null })).text()
    expect(searchXml).toContain('Sun &amp; Moon &lt;Live&gt;')
    expect(searchXml).not.toContain('<Live>')

    const searchJson = await jsonBody(await request('search3', { query: 'Sun' }))
    expect(searchJson.searchResult3.song[0]).toMatchObject({ id: track1Id, title: 'Sun & Moon <Live>' })
  })

  it('accepts API token headers/query, rejects revoked tokens and rate-limits failures per user', async () => {
    expect((await jsonBody(await request('ping', {}, { headerToken: token, params: new URLSearchParams({ f: 'json' }) }))).status).toBe('ok')
    expect((await jsonBody(await request('ping', { apiKey: token, f: 'json' }, { params: new URLSearchParams({ apiKey: token, f: 'json' }) }))).status).toBe('ok')

    const wrong = await jsonBody(await request('ping', { t: md5Hex('wrongsalt'), s: 'salt' }))
    expect(wrong).toMatchObject({ status: 'failed', error: { code: 40 } })
    for (let attempt = 0; attempt < 14; attempt += 1) {
      const response = await request('ping', { t: md5Hex('wrongsalt'), s: 'salt' })
      expect(response.status).toBe(200)
    }
    const blocked = await request('ping', { t: md5Hex('wrongsalt'), s: 'salt' })
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('retry-after')).toBeTruthy()

    const { revokeSubsonicToken } = await import('../src/worker/music/subsonic-auth')
    const tokens = await db.prepare('SELECT id FROM music_subsonic_token WHERE user_id = ?1').bind(OWNER).all<{ id: string }>()
    expect(await revokeSubsonicToken(env, OWNER, tokens.results[0]!.id)).toBe(true)
    const revoked = await jsonBody(await request('ping', {}, { format: 'json', params: new URLSearchParams({ u: 'owner', t: md5Hex(`${token}salt`), s: 'salt', f: 'json' }) }))
    expect(revoked).toMatchObject({ status: 'failed', error: { code: 40 } })
  })
})

describe('OpenSubsonic library, streaming and write isolation', () => {
  it('serves folders, indexes, artists, albums, album lists, search and playlists', async () => {
    expect(await jsonBody(await request('getMusicFolders'))).toMatchObject({
      musicFolders: { musicFolder: [{ id: 1, name: 'Music' }] },
    })
    const artists = await jsonBody(await request('getArtists'))
    expect(artists.artists.index[0].artist.map((artist: { name: string }) => artist.name)).toEqual(expect.arrayContaining(['A & B', 'Another Artist']))

    const indexes = await jsonBody(await request('getIndexes'))
    expect(indexes.indexes.index[0].artist).toHaveLength(2)

    const artistId = `ar_${Buffer.from('A & B').toString('base64url')}`
    const artist = await jsonBody(await request('getArtist', { id: artistId }))
    expect(artist.artist.album[0]).toMatchObject({ name: 'Album "One"', songCount: 2 })

    const albumId = `al_${Buffer.from('A & B\u0000Album "One"').toString('base64url')}`
    const album = await jsonBody(await request('getAlbum', { id: albumId }))
    expect(album.album.song.map((song: { id: string }) => song.id)).toEqual([track1Id, track2Id])

    const directory = await jsonBody(await request('getMusicDirectory', { id: albumId }))
    expect(directory.directory.child.map((song: { id: string }) => song.id)).toEqual([track1Id, track2Id])

    const albumList = await jsonBody(await request('getAlbumList2', { type: 'alphabeticalByName', size: '10', offset: '0' }))
    expect(albumList.albumList2.album.map((entry: { name: string }) => entry.name)).toEqual(['Album "One"', 'Different Album'])

    const search = await jsonBody(await request('search3', { query: 'Second', songCount: '10', artistCount: '10', albumCount: '10' }))
    expect(search.searchResult3.song[0].id).toBe(track2Id)

    const playlists = await jsonBody(await request('getPlaylists'))
    expect(playlists.playlists.playlist[0]).toMatchObject({ id: playlistId, name: 'Road & Trip', songCount: 1 })
    const playlist = await jsonBody(await request('getPlaylist', { id: playlistId }))
    expect(playlist.playlist.entry.map((song: { id: string }) => song.id)).toEqual([track1Id])
  })

  it('streams R2 ranges and prefers a ready Opus transcode variant for maxBitRate', async () => {
    const ranged = await request('stream', { id: track1Id }, {
      params: new URLSearchParams({ u: 'owner', t: md5Hex(`${token}salt`), s: 'salt', f: 'json', id: track1Id }),
      headers: { Range: 'bytes=0-3' },
    })
    expect(ranged.status).toBe(206)
    expect(ranged.headers.get('content-type')).toContain('audio/mpeg')
    expect(Array.from(new Uint8Array(await ranged.arrayBuffer()))).toEqual(Array.from(AUDIO.slice(0, 4)))

    await env.FILES!.put(`music/mp3/${OWNER}/t1-compact.ogg`, VARIANT_AUDIO, { httpMetadata: { contentType: 'audio/ogg' } })
    sqlite.prepare(
      `INSERT INTO music_track_variant (user_id, track_id, kind, quality, target_track_id, status, format, r2_key, size, error, created_at, updated_at)
       VALUES (?, ?, 'transcode', 'compact', ?, 'ready', 'ogg', ?, ?, '', 1, 1)`,
    ).run(OWNER, track1Id, track1Id, `music/mp3/${OWNER}/t1-compact.ogg`, VARIANT_AUDIO.byteLength)

    const variant = await request('stream', { id: track1Id, maxBitRate: '128000' }, {
      params: new URLSearchParams({ u: 'owner', t: md5Hex(`${token}salt`), s: 'salt', id: track1Id, maxBitRate: '128000' }),
    })
    expect(variant.status).toBe(200)
    expect(variant.headers.get('x-inkstone-max-bitrate')).toBe('variant')
    expect(Array.from(new Uint8Array(await variant.arrayBuffer()))).toEqual(Array.from(VARIANT_AUDIO))

    const original = await request('stream', { id: track1Id }, {
      params: new URLSearchParams({ u: 'owner', t: md5Hex(`${token}salt`), s: 'salt', id: track1Id }),
    })
    expect(original.headers.get('x-inkstone-max-bitrate')).toBe('original')
    expect(Array.from(new Uint8Array(await original.arrayBuffer()))).toEqual(Array.from(AUDIO))
  })

  it('serves covers and structured lyrics, and keeps every read/write scoped to the token owner', async () => {
    const cover = await request('getCoverArt', { id: track1Id }, { params: authParams({ id: track1Id }) })
    expect(cover.status).toBe(200)
    expect(cover.headers.get('content-type')).toBe('image/jpeg')
    expect(Array.from(new Uint8Array(await cover.arrayBuffer()))).toEqual(Array.from(COVER))

    const lyrics = await jsonBody(await request('getLyricsBySongId', { id: track1Id }))
    expect(lyrics.lyricsList.structuredLyrics[0]).toMatchObject({
      synced: true,
      displayTitle: 'Sun & Moon <Live>',
    })
    expect(lyrics.lyricsList.structuredLyrics[0].line[0]).toMatchObject({ start: 100, value: 'Hello & <World>' })

    const starred = await jsonBody(await request('getStarred2'))
    expect(starred.starred2.song.map((song: { id: string }) => song.id)).toEqual([track1Id])

    const star = await jsonBody(await request('star', { id: track2Id }))
    expect(star.status).toBe('ok')
    const afterStar = await jsonBody(await request('getStarred2'))
    expect(afterStar.starred2.song.map((song: { id: string }) => song.id)).toEqual(expect.arrayContaining([track1Id, track2Id]))
    await jsonBody(await request('unstar', { id: track2Id }))

    const savedQueue = await jsonBody(await request('savePlayQueue', {
      id: [track1Id, track2Id],
      current: track1Id,
      position: '5000',
    }, { params: authParams({ id: [track1Id, track2Id], current: track1Id, position: '5000' }) }))
    expect(savedQueue.status).toBe('ok')
    const queue = await jsonBody(await request('getPlayQueue'))
    expect(queue.playQueue).toMatchObject({
      current: track1Id,
      position: 5000,
      entry: [{ id: track1Id }, { id: track2Id }],
    })

    const scrobble = await jsonBody(await request('scrobble', { id: track1Id, time: '1700000000', submission: 'true' }))
    expect(scrobble.status).toBe('ok')
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM music_history WHERE user_id = ?1').get(OWNER)).toEqual({ count: 1 })

    const otherParams = (extra: Record<string, string>) => new URLSearchParams({
      u: 'other', t: md5Hex(`${otherToken}salt`), s: 'salt', f: 'json', ...extra,
    })
    const otherSearch = await request('search3', {}, { params: otherParams({ query: 'Sun' }) })
    expect((await jsonBody(otherSearch)).searchResult3.song).toEqual([])
    expect((await jsonBody(await request('getPlaylist', {}, { params: otherParams({ id: playlistId }) }))).error.code).toBe(70)
    expect((await jsonBody(await request('stream', {}, { params: otherParams({ id: track1Id }) }))).error.code).toBe(70)
    expect((await jsonBody(await request('getCoverArt', {}, { params: otherParams({ id: track1Id }) }))).error.code).toBe(70)
    expect((await jsonBody(await request('star', {}, { params: otherParams({ id: track1Id }) }))).error.code).toBe(70)
    expect((await jsonBody(await request('savePlayQueue', {}, { params: otherParams({ id: track1Id, current: track1Id }) }))).error.code).toBe(70)
    expect((await jsonBody(await request('scrobble', {}, { params: otherParams({ id: track1Id }) }))).error.code).toBe(70)
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM music_history WHERE user_id = ?1').get(OTHER)).toEqual({ count: 0 })
    expect((await jsonBody(await request('getAlbum', {}, { params: otherParams({ id: albumIdForOwner() }) }))).error.code).toBe(70)
  })
})

function albumIdForOwner(): string {
  return `al_${Buffer.from('A & B\u0000Album "One"').toString('base64url')}`
}
