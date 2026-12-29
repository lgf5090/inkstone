// @vitest-environment node
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))

import { CredentialVault } from '../src/worker/durable/credential-vault'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { AppBindings, Env } from '../src/worker/env'
import {
  decryptMusicMountSecret,
  decryptMusicMountToken,
  encryptMusicMountSecret,
  encryptMusicMountToken,
} from '../src/worker/lib/crypto'
import { errorResponse } from '../src/worker/lib/errors'
import { musicProviderFor } from '../src/worker/music/providers/account'
import { MusicStore } from '../src/worker/music/store'
import { musicDriveRoutes } from '../src/worker/routes/music-drive'
import { musicRoutes } from '../src/worker/routes/music'
import { testBindings, testDurableObjectNamespace, testR2Bucket } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const USER_A = 'a'.repeat(26)
const USER_B = 'b'.repeat(26)
const PASSWORD = 'subsonic-secret-password-42!'
const USERNAME = 'alice-subsonic'
const BASE_URL = 'https://subsonic.example.com'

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

function md5(value: string): string {
  return createHash('md5').update(value).digest('hex')
}

function subsonicOk(extra: Record<string, unknown> = {}): Response {
  return Response.json({ 'subsonic-response': { status: 'ok', version: '1.16.1', ...extra } })
}

interface MountBody {
  mount: {
    id: string
    kind: string
    name: string
    baseUrl: string
    rootPath: string
    status: string
    hasSecret: boolean
  }
}

describe('Subsonic mount credentials, management routes and real vault round-trip', () => {
  let sqlite: DatabaseSync
  let db: D1Database
  let env: Env
  let app: Hono<AppBindings>
  let callerId: string
  const vaultBacking = new Map<string, unknown>()

  const send = (method: string, path: string, body?: unknown, user = callerId) => app.fetch(
    new Request(`http://localhost${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(user ? { 'x-test-user': user } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
    env,
  )

  async function createMount(overrides: Record<string, unknown> = {}): Promise<MountBody['mount']> {
    const response = await send('POST', '/api/music/drive/subsonic', {
      name: 'Home Subsonic',
      baseUrl: BASE_URL,
      username: USERNAME,
      password: PASSWORD,
      ...overrides,
    })
    expect(response.status).toBe(201)
    return ((await response.json()) as MountBody).mount
  }

  function storedSecret(mountId: string): string {
    const row = sqlite.prepare('SELECT secret FROM music_mount WHERE user_id = ? AND id = ?').get(USER_A, mountId) as { secret: string }
    return row.secret
  }

  beforeEach(() => {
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
    callerId = USER_A

    app = new Hono<AppBindings>()
    app.onError((err, c) => errorResponse(c, err))
    app.use('/api/music/*', async (c, next) => {
      const userId = c.req.header('x-test-user')
      if (userId) {
        c.set('userId', userId)
        c.set('user', {
          id: userId, username: userId, login: userId, name: userId, avatarUrl: '',
          role: 'member', createdAt: 0, settingsRaw: '{}',
        })
      }
      await next()
    })
    app.route('/api/music/drive', musicDriveRoutes)
  })

  afterEach(() => {
    sqlite.close()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('stores a user-bound ciphertext of the exact JSON secret and never exposes it over GET', async () => {
    const mount = await createMount()
    expect(mount.kind).toBe('subsonic')
    expect(mount.hasSecret).toBe(true)
    expect(JSON.stringify(mount)).not.toContain('secret":')

    const ciphertext = storedSecret(mount.id)
    expect(ciphertext.startsWith('v1.')).toBe(true)
    expect(ciphertext).not.toContain(PASSWORD)
    expect(ciphertext).not.toContain(USERNAME)

    const plaintext = await decryptMusicMountSecret(env, USER_A, ciphertext)
    const expectedJson = JSON.stringify({ username: USERNAME, password: PASSWORD })
    expect(plaintext).toBe(expectedJson)
    expect(JSON.parse(plaintext!)).toEqual({ username: USERNAME, password: PASSWORD })
    expect(await decryptMusicMountSecret(env, USER_B, ciphertext)).toBeNull()

    const alistSecret = await encryptMusicMountToken(env, 'm' + '1'.repeat(25), 'alist-token-value')
    await new MusicStore(db, USER_A).createMount({
      kind: 'alist', name: 'Alist drive', baseUrl: 'https://alist.example.com/', rootPath: '/',
      secret: alistSecret, status: 'active',
    })

    const listResponse = await send('GET', '/api/music/drive/subsonic')
    expect(listResponse.status).toBe(200)
    const listText = await listResponse.text()
    expect(listText).not.toContain(ciphertext)
    expect(listText).not.toContain(PASSWORD)
    const list = JSON.parse(listText) as { mounts: Array<{ id: string; kind: string }> }
    expect(list.mounts.map((entry) => entry.id)).toEqual([mount.id])
    expect(list.mounts[0]!.kind).toBe('subsonic')
  })

  it('resolves a real Subsonic provider from DB ciphertext and signs upstream auth with username and password', async () => {
    const mount = await createMount({ baseUrl: `${BASE_URL}/navidrome` })
    const seenUrls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url
      seenUrls.push(url)
      return subsonicOk({ song: { id: 'song-9', title: 'Signed song' } })
    }))

    const provider = await musicProviderFor(env, USER_A, { source: 'subsonic', mountId: mount.id })
    const tracks = await provider.songDetail([`${mount.id}:song-9`])
    expect(tracks[0]?.title).toBe('Signed song')
    expect(seenUrls).toHaveLength(1)

    const requestUrl = new URL(seenUrls[0]!)
    expect(requestUrl.origin).toBe(BASE_URL)
    expect(requestUrl.pathname).toBe('/navidrome/rest/getSong')
    expect(requestUrl.searchParams.get('u')).toBe(USERNAME)
    const salt = requestUrl.searchParams.get('s')!
    expect(salt).toBeTruthy()
    expect(requestUrl.searchParams.get('t')).toBe(md5(`${PASSWORD}${salt}`))
    expect(seenUrls[0]).not.toContain(PASSWORD)
  })

  it('updates fields and only re-encrypts credentials when a new password or username is supplied', async () => {
    const mount = await createMount()
    const originalCiphertext = storedSecret(mount.id)

    const rename = await send('PATCH', `/api/music/drive/subsonic/${mount.id}`, { name: 'Renamed server' })
    expect(rename.status).toBe(200)
    expect(storedSecret(mount.id)).toBe(originalCiphertext)

    const userOnly = await send('PATCH', `/api/music/drive/subsonic/${mount.id}`, { username: 'bob-subsonic', password: '' })
    expect(userOnly.status).toBe(200)
    const afterUserCipher = storedSecret(mount.id)
    expect(afterUserCipher).not.toBe(originalCiphertext)
    expect(JSON.parse((await decryptMusicMountSecret(env, USER_A, afterUserCipher))!)).toEqual({
      username: 'bob-subsonic', password: PASSWORD,
    })

    const newPassword = 'brand-new-subsonic-pass-99'
    const pwResponse = await send('PATCH', `/api/music/drive/subsonic/${mount.id}`, {
      password: newPassword, kind: 'alist',
    })
    expect(pwResponse.status).toBe(200)
    expect(await pwResponse.text()).not.toContain(newPassword)
    expect(JSON.parse((await decryptMusicMountSecret(env, USER_A, storedSecret(mount.id)))!)).toEqual({
      username: 'bob-subsonic', password: newPassword,
    })
    const row = sqlite.prepare('SELECT kind, name FROM music_mount WHERE id = ?').get(mount.id) as { kind: string; name: string }
    expect(row.kind).toBe('subsonic')
    expect(row.name).toBe('Renamed server')
  })

  it('answers 404 for cross-user PATCH, test and DELETE and lets the owner delete with removed:true', async () => {
    const mount = await createMount()
    const upstreamSpy = vi.fn()
    vi.stubGlobal('fetch', upstreamSpy)

    const patchRes = await send('PATCH', `/api/music/drive/subsonic/${mount.id}`, { name: 'Stolen' }, USER_B)
    expect(patchRes.status).toBe(404)
    const testRes = await send('POST', `/api/music/drive/subsonic/${mount.id}/test`, undefined, USER_B)
    expect(testRes.status).toBe(404)
    const delRes = await send('DELETE', `/api/music/drive/subsonic/${mount.id}`, undefined, USER_B)
    expect(delRes.status).toBe(404)

    const alistKindMount = await new MusicStore(db, USER_A).createMount({
      kind: 'alist', name: 'Alist row', baseUrl: 'https://alist.example.com/', rootPath: '/', secret: '', status: 'active',
    })
    expect((await send('PATCH', `/api/music/drive/subsonic/${alistKindMount.id}`, { name: 'Wrong kind' })).status).toBe(404)
    expect((await send('DELETE', `/api/music/drive/subsonic/${alistKindMount.id}`)).status).toBe(404)
    expect(upstreamSpy).not.toHaveBeenCalled()

    const ownerDelete = await send('DELETE', `/api/music/drive/subsonic/${mount.id}`)
    expect(ownerDelete.status).toBe(200)
    expect(await ownerDelete.json()).toEqual({ removed: true })
    const remaining = sqlite.prepare('SELECT COUNT(*) AS count FROM music_mount WHERE id = ?').get(mount.id) as { count: number }
    expect(remaining.count).toBe(0)
  })

  it('rejects metadata, userinfo, non-HTTPS and invalid credential fields with 400 before storing', async () => {
    const invalidBodies: Array<Record<string, unknown>> = [
      { baseUrl: 'http://169.254.169.254/' },
      { baseUrl: 'https://169.254.169.254/' },
      { baseUrl: 'http://subsonic.example.com/' },
      { baseUrl: 'https://user:pass@subsonic.example.com/' },
      { baseUrl: 'https://localhost/subsonic' },
      { baseUrl: 'https://subsonic.example.com/?x=1' },
      { username: '' },
      { username: 'bad\r\nuser' },
      { username: 'u'.repeat(300) },
      { password: '' },
      { password: 'p'.repeat(5000) },
    ]
    for (const overrides of invalidBodies) {
      const response = await send('POST', '/api/music/drive/subsonic', {
        baseUrl: BASE_URL, username: USERNAME, password: PASSWORD, ...overrides,
      })
      expect(response.status, JSON.stringify(overrides)).toBe(400)
    }
    const count = sqlite.prepare('SELECT COUNT(*) AS count FROM music_mount').get() as { count: number }
    expect(count.count).toBe(0)

    const mount = await createMount()
    const badPatch = await send('PATCH', `/api/music/drive/subsonic/${mount.id}`, { baseUrl: 'http://169.254.169.254/' })
    expect(badPatch.status).toBe(400)
    expect((await new MusicStore(db, USER_A).getMount(mount.id))!.baseUrl).toBe(BASE_URL)
  })

  it('tests the live Subsonic ping with u/t/s auth, marks status active on success and error on refusal', async () => {
    const mount = await createMount()
    const store = new MusicStore(db, USER_A)
    await store.updateMount(mount.id, { status: 'error' })

    const pingUrls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url
      pingUrls.push(url)
      return subsonicOk()
    }))
    const okResponse = await send('POST', `/api/music/drive/subsonic/${mount.id}/test`)
    expect(okResponse.status).toBe(200)
    const okBody = await okResponse.json() as { ok: boolean; mount?: { status: string } }
    expect(okBody.ok).toBe(true)
    expect(okBody.mount?.status).toBe('active')
    expect(pingUrls).toHaveLength(1)
    const pingUrl = new URL(pingUrls[0]!)
    expect(pingUrl.origin + pingUrl.pathname).toBe(`${BASE_URL}/rest/ping.view`)
    expect(pingUrl.searchParams.get('u')).toBe(USERNAME)
    expect(pingUrl.searchParams.get('t')).toBe(md5(`${PASSWORD}${pingUrl.searchParams.get('s')}`))

    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      'subsonic-response': { status: 'failed', error: { code: 40, message: 'Wrong username or password' } },
    })))
    const failedResponse = await send('POST', `/api/music/drive/subsonic/${mount.id}/test`)
    expect(failedResponse.status).not.toBe(200)
    const failedText = await failedResponse.text()
    const failedBody = JSON.parse(failedText) as { ok?: boolean; error?: { code?: string } }
    expect(failedBody.ok).not.toBe(true)
    expect(failedBody.error?.code).toBeTruthy()
    expect(failedText).not.toContain(PASSWORD)
    expect(failedText).not.toContain(storedSecret(mount.id))
    expect((await store.getMount(mount.id))!.status).toBe('error')

    vi.stubGlobal('fetch', vi.fn(async () => new Response('Unauthorized', { status: 401 })))
    const httpFail = await send('POST', `/api/music/drive/subsonic/${mount.id}/test`)
    expect(httpFail.status).not.toBe(200)
    expect((await store.getMount(mount.id))!.status).toBe('error')
  })

  it('keeps legacy per-mount token envelopes readable by subsonicProviderFor without double-wrapping failures', async () => {
    const store = new MusicStore(db, USER_A)
    const legacyMount = await store.createMount({
      kind: 'subsonic',
      name: 'Legacy Subsonic',
      baseUrl: BASE_URL,
      rootPath: '',
      secret: '',
      status: 'active',
    })
    const legacyCiphertext = await encryptMusicMountToken(
      env,
      legacyMount.id,
      JSON.stringify({ username: 'legacy-user', password: 'legacy-pass-123' }),
    )
    await store.updateMount(legacyMount.id, { secret: legacyCiphertext })
    expect(await decryptMusicMountToken(env, legacyMount.id, legacyCiphertext)).toBe(
      JSON.stringify({ username: 'legacy-user', password: 'legacy-pass-123' }),
    )

    const seen: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      seen.push(typeof input === 'string' ? input : String(input))
      return subsonicOk({ song: { id: 'old-1', title: 'Legacy track' } })
    }))
    const provider = await musicProviderFor(env, USER_A, { source: 'subsonic', mountId: legacyMount.id })
    await provider.songDetail([`${legacyMount.id}:old-1`])
    const url = new URL(seen[0]!)
    expect(url.searchParams.get('u')).toBe('legacy-user')
    expect(url.searchParams.get('t')).toBe(md5(`legacy-pass-123${url.searchParams.get('s')}`))
  })

  it('streams through the controlled Subsonic proxy route with real vault credentials and never exposes auth tokens', async () => {
    const mount = await createMount()
    const provider = await musicProviderFor(env, USER_A, { source: 'subsonic', mountId: mount.id })
    const metaTracks = await (async () => {
      vi.stubGlobal('fetch', vi.fn(async () => subsonicOk({ song: { id: 'song-stream', title: 'Stream song', suffix: 'mp3', duration: 180 } })))
      return await provider.songDetail([`${mount.id}:song-stream`])
    })()
    const store = new MusicStore(db, USER_A)
    const saved = await store.upsertTrack(metaTracks[0]!)

    const streamUrls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as Request).url
      streamUrls.push(url)
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 206,
        headers: { 'content-type': 'audio/mpeg', 'content-range': 'bytes 0-3/4', 'content-length': '4' },
      })
    }))
    const fullApp = new Hono<AppBindings>()
    fullApp.onError((err, c) => errorResponse(c, err))
    fullApp.use('/api/music/*', async (c, next) => {
      c.set('userId', USER_A)
      c.set('user', {
        id: USER_A, username: USER_A, login: USER_A, name: USER_A, avatarUrl: '',
        role: 'member', createdAt: 0, settingsRaw: '{}',
      })
      await next()
    })
    fullApp.route('/api/music', musicRoutes)

    const response = await fullApp.fetch(new Request(`http://localhost/api/music/media/stream/${saved.id}`, {
      headers: { range: 'bytes=0-3' },
    }), env)
    expect(response.status).toBe(206)
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]))
    expect(response.headers.get('location')).toBeNull()
    expect(JSON.stringify([...response.headers])).not.toContain('t=')
    expect(streamUrls).toHaveLength(1)
    const upstream = new URL(streamUrls[0]!)
    expect(upstream.origin).toBe(BASE_URL)
    expect(upstream.pathname).toBe('/rest/stream')
    expect(upstream.searchParams.get('u')).toBe(USERNAME)
    expect(upstream.searchParams.get('t')).toBe(md5(`${PASSWORD}${upstream.searchParams.get('s')}`))
    expect(streamUrls[0]).not.toContain(PASSWORD)
  })

  it('accepts only raster Subsonic covers with nosniff and cancels rejected bodies', async () => {
    const mount = await createMount()
    const fullApp = new Hono<AppBindings>()
    fullApp.onError((err, c) => errorResponse(c, err))
    fullApp.use('/api/music/*', async (c, next) => {
      c.set('userId', USER_A)
      c.set('user', {
        id: USER_A, username: USER_A, login: USER_A, name: USER_A, avatarUrl: '',
        role: 'member', createdAt: 0, settingsRaw: '{}',
      })
      await next()
    })
    fullApp.route('/api/music', musicRoutes)

    vi.stubGlobal('fetch', vi.fn(async () => new Response('<svg></svg>', {
      status: 200, headers: { 'content-type': 'image/svg+xml' },
    })))
    const svg = await fullApp.fetch(new Request(
      `http://localhost/api/music/media/mount-cover?mountId=${mount.id}&coverId=cov-1`,
    ), env)
    expect(svg.status).toBe(502)

    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([137, 80, 78, 71]), {
      status: 200, headers: { 'content-type': 'image/png' },
    })))
    const png = await fullApp.fetch(new Request(
      `http://localhost/api/music/media/mount-cover?mountId=${mount.id}&coverId=cov-1`,
    ), env)
    expect(png.status).toBe(200)
    expect(png.headers.get('content-type')).toBe('image/png')
    expect(png.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it('surfaces provider misconfiguration as a clean MusicProviderError rather than an unhandled crash', async () => {
    const store = new MusicStore(db, USER_A)
    const broken = await store.createMount({
      kind: 'subsonic',
      name: 'Broken credential',
      baseUrl: BASE_URL,
      rootPath: '/',
      secret: await encryptMusicMountSecret(env, USER_A, JSON.stringify({ username: 'only-user' })),
      status: 'active',
    })
    await expect(musicProviderFor(env, USER_A, { source: 'subsonic', mountId: broken.id })).rejects.toMatchObject({
      code: 'mount_required',
    })

    const nonJson = await store.createMount({
      kind: 'subsonic',
      name: 'Plain token',
      baseUrl: BASE_URL,
      rootPath: '/',
      secret: await encryptMusicMountSecret(env, USER_A, 'just-an-opaque-token'),
      status: 'active',
    })
    await expect(musicProviderFor(env, USER_A, { source: 'subsonic', mountId: nonJson.id })).rejects.toMatchObject({
      code: 'mount_required',
    })
  })
})
