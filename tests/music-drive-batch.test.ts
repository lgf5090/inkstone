// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))

import { DEFAULT_MUSIC_SETTINGS } from '../src/shared/music/model'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { MusicStore } from '../src/worker/music/store'
import { musicRoutes } from '../src/worker/routes/music'
import { moveAlistFile } from '../src/worker/music/cloud/alist'
import { computeUploadEtaSeconds } from '../src/client/features/music/store/cloud-uploads'
import { testBindings, testR2Bucket, type TestR2Bucket } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const OWNER = 'c'.repeat(26)
const TARGET = 't'.repeat(26)
const DAV = 'https://dav.example.com'

const vaultValues = new Map<string, unknown>()

const vault = {
  idFromName: () => 'vault-id',
  get: () => ({
    async fetch(url: string, init: { body?: unknown }): Promise<Response> {
      const request = JSON.parse(String(init.body)) as { value?: unknown; ciphertext?: string }
      if (url.endsWith('/encrypt')) {
        const ciphertext = `cipher-${vaultValues.size + 1}`
        vaultValues.set(ciphertext, request.value)
        return Response.json({ ciphertext })
      }
      if (url.endsWith('/decrypt')) {
        if (!request.ciphertext || !vaultValues.has(request.ciphertext)) return Response.json({}, { status: 422 })
        return Response.json({ value: vaultValues.get(request.ciphertext) })
      }
      return Response.json({}, { status: 404 })
    },
  }),
}

const app = new Hono<AppBindings>()
app.onError((err, c) => errorResponse(c, err))
app.use('/api/music/*', async (c, next) => {
  c.set('userId', OWNER)
  c.set('user', {
    id: OWNER,
    username: OWNER,
    login: OWNER,
    name: OWNER,
    avatarUrl: '',
    role: 'owner',
    createdAt: 0,
    settingsRaw: '{}',
  })
  await next()
})
app.route('/api/music', musicRoutes)

let sqlite: DatabaseSync
let db: D1Database
let env: Env
let bucket: TestR2Bucket

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
  vaultValues.clear()
  bucket = testR2Bucket()
  env = testBindings(db, {
    CREDENTIAL_VAULT: vault as unknown as Env['CREDENTIAL_VAULT'],
    FILES: bucket,
  })
  sqlite.prepare(
    `INSERT INTO backup_targets (id, user_id, type, name, enabled, config, secret, created_at, updated_at)
     VALUES (?, ?, 'webdav', 'Drive', 1, ?, 'cipher-1', 1, 1)`,
  ).run(TARGET, OWNER, JSON.stringify({ url: DAV, username: 'reader' }))
  vaultValues.set('cipher-1', { password: 'secret' })
  await new MusicStore(db, OWNER).saveSettings({ ...DEFAULT_MUSIC_SETTINGS, cloudWebdavTargetId: TARGET })
})

afterEach(() => {
  sqlite.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function send(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  headers.set('x-test-user', OWNER)
  if ((init.method ?? 'GET') !== 'GET') {
    headers.set('X-Inkstone-Client', '1')
    if (!headers.has('content-type')) headers.set('content-type', 'application/json')
  }
  return app.fetch(new Request(`http://localhost${path}`, { ...init, headers }), env)
}

async function seedObject(key: string, displayName: string, size: number, createdAt: number, trashed = false): Promise<void> {
  await new MusicStore(db, OWNER).registerObject({
    r2Key: key,
    trackId: null,
    format: 'mp3',
    quality: 'original',
    size,
    sha256: '',
    createdAt,
  })
  sqlite.prepare(
    `UPDATE music_object SET display_name = ?, folder_path = '', deleted_at = ? WHERE user_id = ? AND r2_key = ?`,
  ).run(displayName, trashed ? createdAt + 1 : null, OWNER, key)
}

describe('R2 listing search and sort', () => {
  it('applies query, sort order and LIKE escaping through the real route', async () => {
    await seedObject('music/mp3/u/a.mp3', 'Alpha', 300, 1_000)
    await seedObject('music/mp3/u/b.mp3', 'beta', 100, 3_000)
    await seedObject('music/mp3/u/c.mp3', 'Gamma', 200, 2_000)
    await seedObject('music/mp3/u/trash.mp3', 'Alpha deleted', 50, 4_000, true)

    const byNameAsc = await send('/api/music/drive/r2?sort=name&order=asc&q=a')
    expect(byNameAsc.status).toBe(200)
    const body = await byNameAsc.json() as { entries: Array<{ displayName: string }>; page: number }
    expect(body.page).toBe(1)
    expect(body.entries.map((entry) => entry.displayName)).toEqual(['Alpha', 'beta', 'Gamma'])

    const alphaOnly = await send('/api/music/drive/r2?sort=name&order=asc&q=alp')
    const alphaBody = await alphaOnly.json() as { entries: Array<{ displayName: string }> }
    expect(alphaBody.entries.map((entry) => entry.displayName)).toEqual(['Alpha'])

    const bySizeDesc = await send('/api/music/drive/r2?sort=size&order=desc')
    const sized = await bySizeDesc.json() as { entries: Array<{ size: number }> }
    expect(sized.entries.map((entry) => entry.size)).toEqual([300, 200, 100])

    // '_' is a LIKE wildcard; escaping must make 'a_c' only match literal names, not 'abc'.
    await seedObject('music/mp3/u/under.mp3', 'a_c', 10, 5_000)
    const escaped = await send(`/api/music/drive/r2?q=${encodeURIComponent('a_c')}`)
    const escapedBody = await escaped.json() as { entries: Array<{ displayName: string }> }
    expect(escapedBody.entries.map((entry) => entry.displayName)).toEqual(['a_c'])

    const trash = await send('/api/music/drive/r2/trash?q=Alpha')
    const trashBody = await trash.json() as { entries: Array<{ displayName: string }> }
    expect(trashBody.entries.map((entry) => entry.displayName)).toEqual(['Alpha deleted'])
  })
})

describe('WebDAV move and batch move routes', () => {
  it('moves a single file, reports conflict, and reports per-file outcomes for batches', async () => {
    const moves: Array<{ source: string; destination: string }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET')
      if (method === 'MKCOL') return new Response(null, { status: 201 })
      if (method === 'MOVE') {
        const destination = new Headers(init?.headers).get('Destination') ?? ''
        moves.push({ source: decodeURIComponent(new URL(url).pathname), destination: decodeURIComponent(destination) })
        if (url.endsWith('missing.mp3')) return new Response(null, { status: 404 })
        if (url.endsWith('conflict.mp3')) return new Response(null, { status: 412 })
        return new Response(null, { status: 201 })
      }
      if (method === 'PROPFIND') {
        return new Response('<D:multistatus xmlns:D="DAV:"><D:response><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response></D:multistatus>', { status: 207 })
      }
      return new Response(null, { status: 200 })
    }))

    const single = await send('/api/music/drive/webdav/move', {
      method: 'POST',
      body: JSON.stringify({ from: 'Album/one.mp3', to: 'Archive/two.mp3' }),
    })
    expect(single.status).toBe(200)
    expect(moves).toHaveLength(1)
    expect(moves[0]?.destination).toContain('Archive/two.mp3')

    const batch = await send('/api/music/drive/webdav/move-batch', {
      method: 'POST',
      body: JSON.stringify({
        paths: ['Album/ok.mp3', 'Album/missing.mp3', 'Album/conflict.mp3'],
        targetDir: 'Archive',
      }),
    })
    expect(batch.status).toBe(200)
    const result = await batch.json() as { moved: string[]; skipped: Array<{ path: string; reason: string }> }
    expect(result.moved).toEqual(['Album/ok.mp3'])
    expect(result.skipped).toEqual([
      { path: 'Album/missing.mp3', reason: 'missing' },
      { path: 'Album/conflict.mp3', reason: 'conflict' },
    ])
  })
})

describe('Alist cross-directory move with rename', () => {
  it('calls fs/move then fs/rename so the new filename survives a folder change', async () => {
    const calls: Array<{ path: string; body: Record<string, unknown> }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const path = new URL(url).pathname
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
      calls.push({ path, body })
      return new Response(JSON.stringify({ code: 200, message: 'success', data: null }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }))

    const moved = await moveAlistFile(
      { mount: { name: 'Music' } as Parameters<typeof moveAlistFile>[0]['mount'], base: new URL('https://alist.example.com'), root: '/music', token: 'token' },
      'A/song.mp3',
      'B/renamed.mp3',
    )
    expect(moved).toBe(true)
    expect(calls.map((call) => call.path)).toEqual(['/api/fs/move', '/api/fs/rename'])
    expect(calls[0]?.body).toMatchObject({ src_dir: '/music/A', dst_dir: '/music/B', names: ['song.mp3'] })
    expect(calls[1]?.body).toMatchObject({ dir: '/music/B', name: 'song.mp3', newname: 'renamed.mp3' })
  })
})

describe('computeUploadEtaSeconds', () => {
  it('computes ETA only while a positive transfer speed is known', () => {
    expect(computeUploadEtaSeconds(100, 40, 20)).toBe(3)
    expect(computeUploadEtaSeconds(100, 40, 0)).toBeNull()
    expect(computeUploadEtaSeconds(100, 100, 20)).toBeNull()
  })
})
