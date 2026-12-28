import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { encryptMusicCookie } from '../src/worker/lib/crypto'
import { CredentialVault } from '../src/worker/durable/credential-vault'
import type { AppBindings, Env } from '../src/worker/env'
import { musicRoutes } from '../src/worker/routes/music'
import { MusicStore } from '../src/worker/music/store'
import { inviteMember, respondToInvite } from '../src/worker/music/playlist-members'
import { testBindings, testDurableObjectNamespace, testR2Bucket } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))

const OWNER_ID = '0123456789abcdefghjkmnpqrs'
const MEMBER_ID = 'b23456789abcdefghjkmnpqrs0'
const OWNER_COOKIE = 'MUSIC_U=owner-vip-token; __csrf=owner-csrf'
const MEMBER_COOKIE = 'MUSIC_U=member-vip-token; __csrf=member-csrf'
const STREAM_URL = 'https://m1.music.126.net/shared-audit.mp3'
const AUDIO = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 1, 2, 3, 4, 5])
const MASTER_BYTES = new Uint8Array([0x4d, 0x41, 0x53, 0x54, 0x45, 0x52])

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

describe('P1-33 collaborative playlist permission boundaries', () => {
  let sqlite: DatabaseSync
  let db: D1Database
  let env: Env
  let app: Hono<AppBindings>
  let callerId: string
  let playlistId: string
  let onlineTrackId: string
  let masterTrackId: string
  const vaultBacking = new Map<string, unknown>()
  let upstreamCookies: Array<string | null>

  const call = (method: string, path: string, body?: unknown) => app.fetch(
    new Request('http://localhost' + path, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
    env,
  )

  beforeEach(async () => {
    sqlite = new DatabaseSync(':memory:')
    for (const sql of SCHEMA_STATEMENTS) sqlite.exec(sql)
    db = makeD1(sqlite)
    vaultBacking.clear()
    env = testBindings(db, {
      FILES: testR2Bucket(),
      DO_AUTH_KEY: 'test-internal-key',
      CREDENTIAL_VAULT: testDurableObjectNamespace(async (request) =>
        new CredentialVault(fakeVaultState(vaultBacking), env).fetch(request)),
    })
    callerId = OWNER_ID

    app = new Hono<AppBindings>()
    app.onError((err, c) => errorResponse(c, err))
    app.use('/api/music/*', async (c, next) => {
      c.set('userId', callerId)
      c.set('user', {
        id: callerId, username: callerId, login: callerId, name: callerId, avatarUrl: '',
        role: 'member', createdAt: 0, settingsRaw: '{}',
      })
      await next()
    })
    app.route('/api/music', musicRoutes)

    const ownerStore = new MusicStore(db, OWNER_ID)
    const online = await ownerStore.upsertTrack({
      provider: 'netease',
      providerId: '88001',
      title: 'Shared online song',
      format: 'mp3',
      size: AUDIO.byteLength,
    })
    onlineTrackId = online.id
    const masterKey = `music/mp3/${OWNER_ID}/master.flac`
    const coverKey = `music/covers/${OWNER_ID}/master-cover.jpg`
    await env.FILES!.put(masterKey, MASTER_BYTES, { httpMetadata: { contentType: 'audio/flac' } })
    await env.FILES!.put(coverKey, new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { httpMetadata: { contentType: 'image/jpeg' } })
    const master = await ownerStore.upsertTrack({
      provider: 'upload',
      providerId: 'master-upload-1',
      title: 'Private master',
      format: 'flac',
      r2Key: masterKey,
      coverKey,
      size: MASTER_BYTES.byteLength,
    })
    masterTrackId = master.id

    const playlist = await ownerStore.createPlaylist({ name: 'Collab', description: '' })
    playlistId = playlist.id
    await ownerStore.addPlaylistItem(playlistId, online.id)
    await ownerStore.addPlaylistItem(playlistId, master.id)
    await inviteMember(db, OWNER_ID, playlistId, MEMBER_ID, Date.now())
    await respondToInvite(db, playlistId, MEMBER_ID, 'accepted', Date.now())

    const ownerCipher = await encryptMusicCookie(env, OWNER_ID, OWNER_COOKIE)
    await ownerStore.saveAccount({
      accountId: 'owner-netease', nickname: 'Owner', avatarUrl: '', cookieCiphertext: ownerCipher,
    })
    const memberCipher = await encryptMusicCookie(env, MEMBER_ID, MEMBER_COOKIE)
    await new MusicStore(db, MEMBER_ID).saveAccount({
      accountId: 'member-netease', nickname: 'Member', avatarUrl: '', cookieCiphertext: memberCipher,
    })

    upstreamCookies = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.startsWith('https://music.163.com/weapi/')) {
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
        upstreamCookies.push(headers.get('Cookie'))
        return Response.json({
          code: 200,
          data: [{ id: 88001, url: STREAM_URL, type: 'mp3', br: 320_000, size: AUDIO.byteLength, level: 'exhigh', expi: 1200 }],
        })
      }
      if (url === STREAM_URL) {
        return new Response(AUDIO, {
          status: 200,
          headers: { 'content-type': 'audio/mpeg', 'content-length': String(AUDIO.byteLength) },
        })
      }
      throw new Error(`Unexpected fetch in test: ${url}`)
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    sqlite.close()
  })

  it('lets the owner export original bytes but denies the collaborator while keeping cover and stream access', async () => {
    callerId = MEMBER_ID
    const memberExport = await call('GET', `/api/music/media/export/track/${masterTrackId}`)
    expect(memberExport.status).toBe(404)
    await memberExport.body?.cancel()

    const memberCover = await call('GET', `/api/music/media/cover/${masterTrackId}`)
    expect(memberCover.status).toBe(200)

    const memberStream = await call('GET', `/api/music/media/stream/${onlineTrackId}`)
    expect(memberStream.status).toBe(200)
    expect(new Uint8Array(await memberStream.arrayBuffer())).toEqual(AUDIO)

    callerId = OWNER_ID
    const ownerExport = await call('GET', `/api/music/media/export/track/${masterTrackId}`)
    expect(ownerExport.status).toBe(200)
    expect(ownerExport.headers.get('content-disposition')).toContain('attachment')
    expect(new Uint8Array(await ownerExport.arrayBuffer())).toEqual(MASTER_BYTES)
  })

  it('decrypts the caller cookie with the caller id so shared VIP playback is not anonymous', async () => {
    callerId = MEMBER_ID
    const response = await call('GET', `/api/music/media/stream/${onlineTrackId}`)
    expect(response.status).toBe(200)
    await response.arrayBuffer()

    expect(upstreamCookies.length).toBeGreaterThan(0)
    for (const cookie of upstreamCookies) {
      expect(cookie).toContain('MUSIC_U=member-vip-token')
      expect(cookie).not.toContain('owner-vip-token')
    }
  })

  it('never maps an unknown member role to owner and denies owner-only actions', async () => {
    await db.prepare(
      `UPDATE music_playlist_member SET role = 'superuser' WHERE playlist_id = ?1 AND user_id = ?2`,
    ).bind(playlistId, MEMBER_ID).run()

    callerId = MEMBER_ID
    const memberStore = new MusicStore(db, MEMBER_ID)
    const access = await memberStore.resolvePlaylistAccess(playlistId)
    expect(access?.role ?? null).not.toBe('owner')

    const listening = await call('PUT', `/api/music/library/listening/${playlistId}`, { status: 'playing' })
    expect([403, 404]).toContain(listening.status)
    expect(listening.status).not.toBe(200)
  })
})
