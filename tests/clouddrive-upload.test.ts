import { DatabaseSync } from 'node:sqlite'
import * as nodeStreamWeb from 'node:stream/web'
import { unzipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/worker/app'
import { hashToken } from '../src/worker/lib/session-store'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket, type TestR2Bucket } from './doubles/bindings'
import type { Env } from '../src/worker/env'
import { newId } from '../src/worker/lib/id'
import * as external from '../src/worker/clouddrive/external'
import { effectiveMeta } from '../src/worker/clouddrive/meta'

const NodeFixedLengthStream = (nodeStreamWeb as unknown as {
  FixedLengthStream: new (length: number) => {
    readable: ReadableStream<Uint8Array>
    writable: WritableStream<Uint8Array>
  }
}).FixedLengthStream
Object.defineProperty(globalThis, 'FixedLengthStream', { configurable: true, writable: true, value: NodeFixedLengthStream })

vi.mock('../src/worker/clouddrive/external', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/worker/clouddrive/external')>()
  return { ...actual, readExternal: vi.fn() }
})

const USER_A = 'user-a'
const USER_B = 'user-b'
const TOKEN_A = 'a'.repeat(64)
const TOKEN_B = 'b'.repeat(64)
const MIB = 1024 * 1024

interface Harness {
  sqlite: DatabaseSync
  env: Env
  bucket: TestR2Bucket
  app: ReturnType<typeof createApp>
}

/**
 * The app itself, with a real D1 schema and the in-memory R2 double. CloudDrive is mounted above the
 * `/api/clouddrive` prefix, so the session cookie and the client header are the same ones a browser
 * sends.
 */
async function harness(): Promise<Harness> {
  const sqlite = new DatabaseSync(':memory:')
  const bucket = testR2Bucket()
  const env = testBindings(makeD1(sqlite), { FILES: bucket })
  const app = createApp()
  // The first request builds every table on the real schema, the way the worker boots.
  await app.fetch(new Request('http://localhost/api/health'), env)

  const now = Date.now()
  const users = [
    { id: USER_A, username: 'owner', role: 'owner', token: TOKEN_A },
    { id: USER_B, username: 'member', role: 'member', token: TOKEN_B },
  ]
  for (const user of users) {
    sqlite.prepare(
      `INSERT INTO users (id, username, password_hash, login, name, avatar_url, role, settings, created_at, last_seen_at)
       VALUES (?, ?, 'hash', ?, ?, '', ?, '{}', ?, ?)`,
    ).run(user.id, user.username, user.username, user.username, user.role, now, now)
    sqlite.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(await hashToken(user.token), user.id, now + 600_000, now)
  }
  return { sqlite, env, bucket, app }
}

async function request(
  h: Harness,
  method: string,
  path: string,
  init: RequestInit = {},
  as = USER_A,
): Promise<Response> {
  const headers = new Headers(init.headers)
  headers.set('Cookie', `inkstone_session=${as === USER_B ? TOKEN_B : TOKEN_A}`)
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase())) {
    headers.set('X-Inkstone-Client', '1')
  }
  return await h.app.fetch(new Request(`http://localhost${path}`, { ...init, method, headers }), h.env)
}

interface UploadSessionResponse {
  session: { id: string; strategy: 'direct' | 'multipart'; partSize: number; totalParts: number }
  entryPath: string
  skipped?: boolean
  existing?: { id: string; path: string }
}

async function initUpload(
  h: Harness,
  payload: Record<string, unknown>,
  as = USER_A,
): Promise<Response> {
  return await request(h, 'POST', '/api/clouddrive/uploads', {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  }, as)
}

interface CompleteResponse {
  entry: {
    id: string
    path: string
    name: string
    size: number
    mime: string
    modifiedAt: number
  }
  skipped?: boolean
  entryPath?: string
}

async function uploadSmall(
  h: Harness,
  name: string,
  content: string,
): Promise<{ session: UploadSessionResponse; entry: CompleteResponse['entry']; key: string }> {
  const init = await initUpload(h, {
    parentPath: '/', name, size: content.length, mime: 'text/plain',
  })
  expect(init.status).toBe(200)
  const session = await init.json() as UploadSessionResponse
  const put = await request(h, 'PUT', `/api/clouddrive/uploads/${session.session.id}/content`, {
    body: content,
  })
  expect(put.status).toBe(200)
  const complete = await request(h, 'POST', `/api/clouddrive/uploads/${session.session.id}/complete`, {
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
  expect(complete.status).toBe(200)
  const body = await complete.json() as CompleteResponse
  const row = h.sqlite.prepare(
    'SELECT storage_key FROM CloudDrive_files WHERE user_id = ? AND id = ?',
  ).get(USER_A, body.entry.id) as { storage_key: string } | undefined
  expect(row?.storage_key).toMatch(/^CloudDrive\/[a-z]+\/[0-9a-z]{26}$/)
  return { session: session as UploadSessionResponse, entry: body.entry, key: row!.storage_key }
}

let h: Harness

beforeEach(async () => {
  h = await harness()
})

afterEach(() => {
  vi.restoreAllMocks()
  h.sqlite.close()
})

describe('clouddrive direct upload', () => {
  it('streams one body and completes a file row with the primary R2 key shape', async () => {
    const upload = await uploadSmall(h, 'notes.txt', 'hello world')

    expect(upload.session.session.strategy).toBe('direct')
    expect(upload.session.entryPath).toBe('/notes.txt')
    expect(upload.key).toMatch(/^CloudDrive\/txt\//)
    expect(upload.entry.size).toBe(11)

    const row = h.sqlite.prepare(
      `SELECT id, mount_id, parent_id, kind, name, name_folded, path, category, mime, size,
              storage_kind, storage_key, deleted_at
         FROM CloudDrive_files WHERE user_id = ? AND id = ?`,
    ).get(USER_A, upload.entry.id) as Record<string, unknown>
    expect(row).toMatchObject({
      mount_id: 'primary',
      parent_id: '',
      kind: 'file',
      name: 'notes.txt',
      name_folded: 'notes.txt',
      path: '/notes.txt',
      category: 'txt',
      mime: 'text/plain',
      size: 11,
      storage_kind: 'r2',
      storage_key: upload.key,
      deleted_at: null,
    })
    expect(h.bucket.objects.get(upload.key)?.byteLength).toBe(11)
    expect(h.bucket.types.get(upload.key)).toBe('text/plain')

    const session = h.sqlite.prepare(
      'SELECT status FROM CloudDrive_upload_sessions WHERE user_id = ? AND id = ?',
    ).get(USER_A, upload.session.session.id) as { status: string } | undefined
    expect(session?.status).toBe('completed')
  })

  it('streams direct content and rejects a short body without storing an object', async () => {
    const init = await initUpload(h, { parentPath: '/', name: 'stream.txt', size: 5, mime: 'text/plain' })
    const session = await init.json() as UploadSessionResponse
    const shapes: string[] = []
    const put = h.bucket.put.bind(h.bucket)
    h.bucket.put = async (key, value, options) => {
      shapes.push(value instanceof ReadableStream ? 'stream' : 'buffered')
      return await put(key, value, options)
    }

    const short = await request(h, 'PUT', `/api/clouddrive/uploads/${session.session.id}/content`, { body: 'four' })
    expect(short.status).toBe(400)
    expect(shapes).toEqual(['stream'])
    expect(h.bucket.objects.size).toBe(0)

    const complete = await request(h, 'PUT', `/api/clouddrive/uploads/${session.session.id}/content`, { body: 'hello' })
    expect(complete.status).toBe(200)
    expect(shapes).toEqual(['stream', 'stream'])
    expect([...h.bucket.objects.values()][0]?.byteLength).toBe(5)
  })

  it('renames on a sibling collision and skips when the conflict says so', async () => {
    await uploadSmall(h, 'same.txt', 'one')

    const renamed = await initUpload(h, {
      parentPath: '/', name: 'same.txt', size: 3, mime: 'text/plain', conflict: 'rename',
    })
    expect(renamed.status).toBe(200)
    expect((await renamed.json() as UploadSessionResponse).entryPath).toBe('/same (1).txt')

    const skipped = await initUpload(h, {
      parentPath: '/', name: 'same.txt', size: 3, mime: 'text/plain', conflict: 'skip',
    })
    expect(skipped.status).toBe(200)
    const skippedBody = await skipped.json() as UploadSessionResponse
    expect(skippedBody.skipped).toBe(true)
    expect(skippedBody.existing?.path).toBe('/same.txt')
    expect(skippedBody.session).toBeUndefined()
  })

  it('charges the quota for the bytes a stored version still occupies', async () => {
    const first = await uploadSmall(h, 'v.txt', 'aaaa')
    const init = await initUpload(h, {
      parentPath: '/', name: 'v.txt', size: 4, mime: 'text/plain', conflict: 'overwrite',
    })
    const session = await init.json() as UploadSessionResponse
    await request(h, 'PUT', `/api/clouddrive/uploads/${session.session.id}/content`, { body: 'bbbb' })
    const complete = await request(h, 'POST', `/api/clouddrive/uploads/${session.session.id}/complete`, {
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(complete.status).toBe(200)

    // Four live bytes and four more behind them in version 1: the bucket holds eight, and the capacity
    // card and the upload ceiling must agree about that.
    const capacity = await request(h, 'GET', '/api/clouddrive/capacity')
    expect(capacity.status).toBe(200)
    expect((await capacity.json() as { used: number }).used).toBe(8)
  })

  it('serves a historical version without moving the live file back', async () => {
    const first = await uploadSmall(h, 'v.txt', 'one')
    const init = await initUpload(h, {
      parentPath: '/', name: 'v.txt', size: 3, mime: 'text/plain', conflict: 'overwrite',
    })
    const session = await init.json() as UploadSessionResponse
    await request(h, 'PUT', `/api/clouddrive/uploads/${session.session.id}/content`, { body: 'two' })
    expect((await request(h, 'POST', `/api/clouddrive/uploads/${session.session.id}/complete`, {
      headers: { 'Content-Type': 'application/json' }, body: '{}',
    })).status).toBe(200)

    const versionUrl = `/api/clouddrive/files/${first.entry.id}/versions/1/content`
    const old = await request(h, 'GET', versionUrl)
    expect(old.status).toBe(200)
    expect(await old.text()).toBe('one')
    expect(old.headers.get('content-type')).toBe('text/plain')
    expect(old.headers.get('content-disposition')).toContain("filename*=UTF-8''v.txt")
    // Reading history must not be a restore: the file the reader sees is still the new bytes.
    expect(await (await request(h, 'GET', `/api/clouddrive/files/${first.entry.id}/content`)).text()).toBe('two')

    const ranged = await request(h, 'GET', versionUrl, { headers: { Range: 'bytes=0-1' } })
    expect(ranged.status).toBe(206)
    expect(ranged.headers.get('content-range')).toBe('bytes 0-1/3')
    expect(await ranged.text()).toBe('on')

    const download = await request(h, 'GET', `${versionUrl}?download=1`)
    expect(download.headers.get('content-disposition')).toMatch(/^attachment/)

    const missing = await request(h, 'GET', `/api/clouddrive/files/${first.entry.id}/versions/9/content`)
    expect(missing.status).toBe(404)
  })

  it('keeps the row and versions the old bytes when overwriting', async () => {
    const first = await uploadSmall(h, 'over.txt', 'one')
    const starred = await request(h, 'PATCH', `/api/clouddrive/files/${first.entry.id}`, {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ starred: true }),
    })
    expect(starred.status).toBe(200)

    const init = await initUpload(h, {
      parentPath: '/', name: 'over.txt', size: 3, mime: 'text/plain', conflict: 'overwrite',
    })
    expect(init.status).toBe(200)
    const session = await init.json() as UploadSessionResponse
    expect(session.session.strategy).toBe('direct')

    const put = await request(h, 'PUT', `/api/clouddrive/uploads/${session.session.id}/content`, {
      body: 'two',
    })
    expect(put.status).toBe(200)
    const complete = await request(h, 'POST', `/api/clouddrive/uploads/${session.session.id}/complete`, {
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(complete.status).toBe(200)
    const body = await complete.json() as CompleteResponse

    // The same row, still live: its id is what the star, the tags and any share link point at.
    expect(body.entry.id).toBe(first.entry.id)
    const live = h.sqlite.prepare(
      `SELECT id, size, storage_key, deleted_at, starred_at FROM CloudDrive_files
        WHERE user_id = ? AND path = ?`,
    ).get(USER_A, '/over.txt') as { id: string; size: number; storage_key: string; deleted_at: number | null; starred_at: number | null }
    expect(live.deleted_at).toBeNull()
    expect(live.starred_at).not.toBeNull()
    expect(live.size).toBe(3)
    expect(live.storage_key).not.toBe(first.key)

    // The bytes it replaced survive as version 1, under the key they were written to.
    const versions = h.sqlite.prepare(
      `SELECT version, storage_key, size FROM CloudDrive_file_versions
        WHERE user_id = ? AND file_id = ? ORDER BY version`,
    ).all(USER_A, first.entry.id) as { version: number; storage_key: string; size: number }[]
    expect(versions).toHaveLength(1)
    expect(versions[0]).toMatchObject({ version: 1, storage_key: first.key, size: 3 })
    const superseded = h.bucket.objects.get(first.key)
    expect(new TextDecoder().decode(superseded)).toBe('one')
  })
})

describe('clouddrive multipart upload', () => {
  it('accepts parts out of order, completes, and keeps the declared part size', async () => {
    h.sqlite.prepare(
      `INSERT INTO CloudDrive_settings (user_id, key, value, updated_at)
       VALUES (?, 'upload.partSizeBytes', '5242880', ?)`,
    ).run(USER_A, Date.now())

    const size = 6 * MIB
    const init = await initUpload(h, {
      parentPath: '/', name: 'big.bin', size, mime: 'application/octet-stream',
    })
    expect(init.status).toBe(200)
    const session = await init.json() as UploadSessionResponse
    expect(session.session.strategy).toBe('multipart')
    expect(session.session.partSize).toBe(5 * MIB)
    expect(session.session.totalParts).toBe(2)
    const partShapes: string[] = []
    const resume = h.bucket.resumeMultipartUpload.bind(h.bucket)
    h.bucket.resumeMultipartUpload = (key, uploadId) => {
      const multipart = resume(key, uploadId)
      const uploadPart = multipart.uploadPart.bind(multipart)
      multipart.uploadPart = async (partNumber, value) => {
        partShapes.push(value instanceof ReadableStream ? 'stream' : 'buffered')
        return await uploadPart(partNumber, value)
      }
      return multipart
    }

    const firstPart = new Uint8Array(5 * MIB).fill(1)
    const lastPart = new Uint8Array(MIB).fill(2)
    const last = await request(h, 'PUT', `/api/clouddrive/uploads/${session.session.id}/parts/2`, {
      body: lastPart,
    })
    expect(last.status).toBe(200)
    const first = await request(h, 'PUT', `/api/clouddrive/uploads/${session.session.id}/parts/1`, {
      body: firstPart,
    })
    expect(first.status).toBe(200)
    expect(partShapes).toEqual(['stream', 'stream'])

    const partRows = h.sqlite.prepare(
      'SELECT part_number, size FROM CloudDrive_upload_parts WHERE session_id = ? ORDER BY part_number',
    ).all(session.session.id) as { part_number: number; size: number }[]
    expect(partRows).toEqual([
      { part_number: 1, size: 5 * MIB },
      { part_number: 2, size: MIB },
    ])

    const complete = await request(h, 'POST', `/api/clouddrive/uploads/${session.session.id}/complete`, {
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(complete.status).toBe(200)
    const body = await complete.json() as CompleteResponse
    expect(body.entry.size).toBe(size)

    const stored = h.bucket.objects.get(`CloudDrive/other/${body.entry.id}`)
    expect(stored?.byteLength).toBe(size)
    expect(stored?.[5 * MIB - 1]).toBe(1)
    expect(stored?.[5 * MIB]).toBe(2)
  })

  it('aborts the multipart upload and removes it from the active list', async () => {
    h.sqlite.prepare(
      `INSERT INTO CloudDrive_settings (user_id, key, value, updated_at)
       VALUES (?, 'upload.partSizeBytes', '5242880', ?)`,
    ).run(USER_A, Date.now())

    const init = await initUpload(h, {
      parentPath: '/', name: 'abort.bin', size: 6 * MIB, mime: 'application/octet-stream',
    })
    const session = await init.json() as UploadSessionResponse
    const part = await request(h, 'PUT', `/api/clouddrive/uploads/${session.session.id}/parts/1`, {
      body: new Uint8Array(5 * MIB),
    })
    expect(part.status).toBe(200)

    const listed = await request(h, 'GET', '/api/clouddrive/uploads?status=active')
    const listedBody = await listed.json() as {
      sessions: { id: string; partsUploaded: number; entryPath: string }[]
    }
    expect(listedBody.sessions).toHaveLength(1)
    expect(listedBody.sessions[0]!.id).toBe(session.session.id)
    expect(listedBody.sessions[0]!.partsUploaded).toBe(1)
    expect(listedBody.sessions[0]!.entryPath).toBe('/abort.bin')

    const abort = await request(h, 'POST', `/api/clouddrive/uploads/${session.session.id}/abort`)
    expect(abort.status).toBe(200)
    expect(await abort.json()).toEqual({ ok: true })

    const row = h.sqlite.prepare(
      'SELECT status FROM CloudDrive_upload_sessions WHERE user_id = ? AND id = ?',
    ).get(USER_A, session.session.id) as { status: string }
    expect(row.status).toBe('aborted')
    expect(h.sqlite.prepare(
      'SELECT COUNT(*) AS count FROM CloudDrive_upload_parts WHERE session_id = ?',
    ).get(session.session.id)).toEqual({ count: 0 })

    const active = await request(h, 'GET', '/api/clouddrive/uploads?status=active')
    expect((await active.json() as { sessions: unknown[] }).sessions).toEqual([])

    const complete = await request(h, 'POST', `/api/clouddrive/uploads/${session.session.id}/complete`)
    expect(complete.status).toBe(404)
  })
})

describe('clouddrive content', () => {
  it('serves 200, 206, 304 and 416 with the right headers', async () => {
    const uploaded = await uploadSmall(h, 'range.txt', '0123456789')
    const path = `/api/clouddrive/files/${uploaded.entry.id}/content`

    const full = await request(h, 'GET', path)
    expect(full.status).toBe(200)
    expect(full.headers.get('content-length')).toBe('10')
    expect(full.headers.get('accept-ranges')).toBe('bytes')
    expect(await full.text()).toBe('0123456789')
    const etag = full.headers.get('etag')
    expect(etag).toBeTruthy()

    const partial = await request(h, 'GET', path, { headers: { Range: 'bytes=2-5' } })
    expect(partial.status).toBe(206)
    expect(partial.headers.get('content-range')).toBe('bytes 2-5/10')
    expect(partial.headers.get('content-length')).toBe('4')
    expect(await partial.text()).toBe('2345')

    const notModified = await request(h, 'GET', path, { headers: { 'If-None-Match': etag! } })
    expect(notModified.status).toBe(304)
    expect(notModified.headers.get('etag')).toBe(etag)
    expect(await notModified.text()).toBe('')

    const unsatisfiable = await request(h, 'GET', path, { headers: { Range: 'bytes=100-' } })
    expect(unsatisfiable.status).toBe(416)
    expect(unsatisfiable.headers.get('content-range')).toBe('bytes */10')

    const head = await request(h, 'HEAD', path)
    expect(head.status).toBe(200)
    expect(head.headers.get('content-length')).toBe('10')
    expect(await head.text()).toBe('')

    const download = await request(h, 'GET', `${path}?download=1`)
    expect(download.headers.get('content-disposition')).toMatch(/^attachment;/)
  })

  it('keeps another user from reading the file', async () => {
    const uploaded = await uploadSmall(h, 'private.txt', 'secret')
    const response = await request(
      h, 'GET', `/api/clouddrive/files/${uploaded.entry.id}/content`, {}, USER_B,
    )
    expect(response.status).toBe(404)
    expect((await response.json() as { error: { code: string } }).error.code).toBe('not_found')
  })

  it('falls back to the original image when Image Resizing is not bound', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const init = await initUpload(h, {
      parentPath: '/', name: 'pixel.png', size: png.byteLength, mime: 'image/png',
    })
    const session = await init.json() as UploadSessionResponse
    await request(h, 'PUT', `/api/clouddrive/uploads/${session.session.id}/content`, { body: png })
    const complete = await request(h, 'POST', `/api/clouddrive/uploads/${session.session.id}/complete`, {
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    const body = await complete.json() as CompleteResponse

    const thumbnail = await request(h, 'GET', `/api/clouddrive/files/${body.entry.id}/thumbnail?w=320`)
    expect(thumbnail.status).toBe(200)
    expect(thumbnail.headers.get('x-clouddrive-thumbnail')).toBe('fallback')
    expect(thumbnail.headers.get('content-type')).toBe('image/png')
    expect(thumbnail.headers.get('content-disposition')).toBe('attachment')
    expect(thumbnail.headers.get('content-security-policy')).toContain("default-src 'none'")
  })

  it('refuses svg thumbnails instead of serving the raw document', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    const init = await initUpload(h, {
      parentPath: '/', name: 'vector.svg', size: svg.length, mime: 'image/svg+xml',
    })
    const session = await init.json() as UploadSessionResponse
    const put = await request(h, 'PUT', `/api/clouddrive/uploads/${session.session.id}/content`, { body: svg })
    expect(put.status).toBe(200)
    const complete = await request(h, 'POST', `/api/clouddrive/uploads/${session.session.id}/complete`, {
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    const body = await complete.json() as CompleteResponse

    const thumbnail = await request(h, 'GET', `/api/clouddrive/files/${body.entry.id}/thumbnail?w=320`)
    expect(thumbnail.status).toBe(415)
    expect((await thumbnail.json() as { error: { code: string } }).error.code).toBe('invalid_file_type')

    const listing = await request(h, 'GET', '/api/clouddrive/files')
    const listed = await listing.json() as { files: { id: string; hasThumbnail: boolean }[] }
    expect(listed.files.find((file) => file.id === body.entry.id)?.hasThumbnail).toBe(false)
  })

  it('caches thumbnails only with a matching v and answers 304 for If-None-Match', async () => {
    const content = 'not-a-real-png'
    const init = await initUpload(h, { parentPath: '/', name: 'thumb.png', size: content.length, mime: 'image/png' })
    const session = await init.json() as UploadSessionResponse
    await request(h, 'PUT', `/api/clouddrive/uploads/${session.session.id}/content`, { body: content })
    const complete = await request(h, 'POST', `/api/clouddrive/uploads/${session.session.id}/complete`, {
      headers: { 'Content-Type': 'application/json' }, body: '{}',
    })
    const body = await complete.json() as CompleteResponse
    const url = `/api/clouddrive/files/${body.entry.id}/thumbnail?w=320`
    const plain = await request(h, 'GET', url)
    expect(plain.status).toBe(200)
    expect(plain.headers.get('cache-control')).toBe('private, no-store')
    const versionedUrl = `${url}&v=${body.entry.modifiedAt}`
    const cached = await request(h, 'GET', versionedUrl)
    expect(cached.status).toBe(200)
    expect(cached.headers.get('cache-control')).toBe('private, max-age=86400')
    const etag = cached.headers.get('etag')
    expect(etag).toBeTruthy()
    const notModified = await request(h, 'GET', versionedUrl, { headers: { 'If-None-Match': etag! } })
    expect(notModified.status).toBe(304)
  })

  it('authorizes external thumbnails before reading and replaces unsafe upstream headers', async () => {
    const mountId = newId()
    const storageId = newId()
    const now = Date.now()
    h.sqlite.prepare(
      `INSERT INTO CloudDrive_storages (user_id,id,name,type,config,credentials,status,created_at,updated_at)
       VALUES (?, ?, 'External', 'url_tree', '{}', '', 'enabled', ?, ?)`,
    ).run(USER_A, storageId, now, now)
    h.sqlite.prepare(
      `INSERT INTO CloudDrive_mounts (user_id,id,storage_id,name,mount_path,created_at,updated_at)
       VALUES (?, ?, ?, 'External', '/drive', ?, ?)`,
    ).run(USER_A, mountId, storageId, now, now)
    const locked = await request(h, 'PUT', '/api/clouddrive/meta', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mountId, path: '/private', password: 'folder password' }),
    })
    expect(locked.status).toBe(200)
    const read = vi.mocked(external.readExternal).mockReset()
    const id = external.externalEntryId(mountId, '/private/photo.png')
    expect(external.parseExternalEntryId(id)).toEqual({ mountId, path: '/private/photo.png', ref: null })
    expect((await effectiveMeta(h.env.DB, USER_A, mountId, '/private')).passwordHash).not.toBe('')
    const denied = await request(h, 'GET', `/api/clouddrive/files/${id}/thumbnail`)
    expect(denied.status, await denied.clone().text()).toBe(403)
    expect(read).not.toHaveBeenCalled()

    read.mockResolvedValue(new Response('png bytes', {
      headers: {
        'Content-Type': 'image/png',
        'Content-Disposition': 'attachment; filename="upstream.png"',
        'Content-Security-Policy': "default-src 'self'",
        'Set-Cookie': 'secret=value',
        'X-Upstream-Private': 'do-not-forward',
      },
    }))
    const openId = external.externalEntryId(mountId, '/photo.png')
    const thumbnail = await request(h, 'GET', `/api/clouddrive/files/${openId}/thumbnail`)
    expect(thumbnail.status).toBe(200)
    expect(thumbnail.headers.get('content-type')).toBe('image/png')
    expect(thumbnail.headers.get('content-disposition')).toBe('inline')
    expect(thumbnail.headers.get('x-content-type-options')).toBe('nosniff')
    expect(thumbnail.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(thumbnail.headers.get('set-cookie')).toBeNull()
    expect(thumbnail.headers.get('x-upstream-private')).toBeNull()
  })

  it('rejects non-image and oversized external thumbnail responses', async () => {
    const mountId = newId()
    const storageId = newId()
    const now = Date.now()
    h.sqlite.prepare(
      `INSERT INTO CloudDrive_storages (user_id,id,name,type,config,credentials,status,created_at,updated_at)
       VALUES (?, ?, 'External', 'url_tree', '{}', '', 'enabled', ?, ?)`,
    ).run(USER_A, storageId, now, now)
    h.sqlite.prepare(
      `INSERT INTO CloudDrive_mounts (user_id,id,storage_id,name,mount_path,created_at,updated_at)
       VALUES (?, ?, ?, 'External', '/drive', ?, ?)`,
    ).run(USER_A, mountId, storageId, now, now)
    const read = vi.mocked(external.readExternal).mockReset()
    const id = external.externalEntryId(mountId, '/photo.png')
    read.mockResolvedValueOnce(new Response('<script>alert(1)</script>', {
      headers: { 'Content-Type': 'image/svg+xml' },
    }))
    expect((await request(h, 'GET', `/api/clouddrive/files/${id}/thumbnail`)).status).toBe(400)
    read.mockResolvedValueOnce(new Response('small', {
      headers: { 'Content-Type': 'image/png', 'Content-Length': String(11 * 1024 * 1024) },
    }))
    expect((await request(h, 'GET', `/api/clouddrive/files/${id}/thumbnail`)).status).toBe(413)
    read.mockResolvedValueOnce(new Response(new Uint8Array(11 * 1024 * 1024), {
      headers: { 'Content-Type': 'image/png' },
    }))
    expect((await request(h, 'GET', `/api/clouddrive/files/${id}/thumbnail`)).status).toBe(413)
  })

  it('rejects invalid thumbnail widths', async () => {
    const uploaded = await uploadSmall(h, 'w.txt', 'x')
    const response = await request(h, 'GET', `/api/clouddrive/files/${uploaded.entry.id}/thumbnail?w=99`)
    expect(response.status).toBe(400)
  })

  it('streams a zip of the drive instead of answering 501', async () => {
    await uploadSmall(h, 'note.txt', 'zip me')
    const response = await request(h, 'GET', '/api/clouddrive/download/zip?mount=primary&path=/')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/zip')
    expect(response.headers.get('content-disposition')).toContain('attachment')
    const unzipped = unzipSync(new Uint8Array(await response.arrayBuffer()))
    expect(Object.keys(unzipped)).toEqual(['note.txt'])
    expect(new TextDecoder().decode(unzipped['note.txt'])).toBe('zip me')

    const external = await request(h, 'GET', '/api/clouddrive/download/zip?mount=missing&path=/')
    expect(external.status).toBe(404)
  })
})

describe('clouddrive upload validation', () => {
  it('rejects traversal in the parent path and the file name', async () => {
    const parent = await initUpload(h, {
      parentPath: '/../secret', name: 'a.txt', size: 1, mime: 'text/plain',
    })
    expect(parent.status).toBe(400)
    expect((await parent.json() as { error: { code: string } }).error.code).toBe('clouddrive_path_invalid')

    const name = await initUpload(h, {
      parentPath: '/', name: '../a.txt', size: 1, mime: 'text/plain',
    })
    expect(name.status).toBe(400)
    expect((await name.json() as { error: { code: string } }).error.code).toBe('clouddrive_path_invalid')
  })

  it('requires an existing live parent folder', async () => {
    const response = await initUpload(h, {
      parentPath: '/missing', name: 'a.txt', size: 1, mime: 'text/plain',
    })
    expect(response.status).toBe(404)
  })

  it('refuses a mount other than the primary one', async () => {
    const response = await initUpload(h, {
      mountId: 'photos', parentPath: '/', name: 'a.txt', size: 1, mime: 'text/plain',
    })
    expect(response.status).toBe(400)
    expect((await response.json() as { error: { code: string } }).error.code).toBe('clouddrive_mount_unavailable')
  })

  it('enforces the configured file-size limit', async () => {
    h.sqlite.prepare(
      `INSERT INTO CloudDrive_settings (user_id, key, value, updated_at)
       VALUES (?, 'upload.maxFileBytes', '1048576', ?)`,
    ).run(USER_A, Date.now())
    const response = await initUpload(h, {
      parentPath: '/', name: 'too.bin', size: 2 * MIB, mime: 'application/octet-stream',
    })
    expect(response.status).toBe(413)
  })

  it('enforces the per-user quota from the deduplicated storage keys', async () => {
    h.sqlite.prepare(
      `INSERT INTO CloudDrive_settings (user_id, key, value, updated_at)
       VALUES (?, 'quota.defaultUserBytes', '10', ?)`,
    ).run(USER_A, Date.now())
    const response = await initUpload(h, {
      parentPath: '/', name: 'quota.txt', size: 11, mime: 'text/plain',
    })
    expect(response.status).toBe(403)
    expect((await response.json() as { error: { code: string } }).error.code).toBe('clouddrive_quota_exceeded')
  })

  it('completes an upload once when two requests race and both answer with the same entry', async () => {
    const init = await initUpload(h, { parentPath: '/', name: 'race.txt', size: 5, mime: 'text/plain' })
    const session = await init.json() as UploadSessionResponse
    const put = await request(h, 'PUT', `/api/clouddrive/uploads/${session.session.id}/content`, { body: 'hello' })
    expect(put.status).toBe(200)
    const complete = (): Promise<Response> => request(h, 'POST', `/api/clouddrive/uploads/${session.session.id}/complete`, {
      headers: { 'Content-Type': 'application/json' }, body: '{}',
    })
    const [first, second] = await Promise.all([complete(), complete()])
    expect([first.status, second.status]).toEqual([200, 200])
    const entries = await Promise.all([first.json(), second.json()]) as CompleteResponse[]
    expect(entries[0]!.entry.id).toBe(entries[1]!.entry.id)
    const count = h.sqlite.prepare('SELECT COUNT(*) AS count FROM CloudDrive_files WHERE user_id = ?').get(USER_A) as { count: number }
    expect(count.count).toBe(1)
  })

  it('refuses a completed upload that would exceed the quota and releases its session', async () => {
    const init = await initUpload(h, { parentPath: '/', name: 'late.txt', size: 5, mime: 'text/plain' })
    const session = await init.json() as UploadSessionResponse
    const put = await request(h, 'PUT', `/api/clouddrive/uploads/${session.session.id}/content`, { body: 'hello' })
    expect(put.status).toBe(200)
    h.sqlite.prepare(
      `INSERT INTO CloudDrive_settings (user_id, key, value, updated_at)
       VALUES (?, 'quota.defaultUserBytes', '4', ?)`,
    ).run(USER_A, Date.now())
    const complete = await request(h, 'POST', `/api/clouddrive/uploads/${session.session.id}/complete`, {
      headers: { 'Content-Type': 'application/json' }, body: '{}',
    })
    expect(complete.status).toBe(409)
    expect((await complete.json() as { error: { code: string } }).error.code).toBe('clouddrive_quota_exceeded')
    expect(h.bucket.objects.size).toBe(0)
    expect(h.sqlite.prepare('SELECT COUNT(*) AS count FROM CloudDrive_upload_sessions WHERE id = ?').get(session.session.id)).toEqual({ count: 0 })
  })
})

describe('clouddrive file versions', () => {
  async function overwrite(h: Harness, name: string, content: string): Promise<{ entry: CompleteResponse['entry']; key: string }> {
    const init = await initUpload(h, {
      parentPath: '/', name, size: content.length, mime: 'text/plain', conflict: 'overwrite',
    })
    expect(init.status).toBe(200)
    const session = await init.json() as UploadSessionResponse
    const put = await request(h, 'PUT', `/api/clouddrive/uploads/${session.session.id}/content`, { body: content })
    expect(put.status).toBe(200)
    const complete = await request(h, 'POST', `/api/clouddrive/uploads/${session.session.id}/complete`, {
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(complete.status).toBe(200)
    const body = await complete.json() as CompleteResponse
    const row = h.sqlite.prepare('SELECT storage_key FROM CloudDrive_files WHERE user_id = ? AND id = ?')
      .get(USER_A, body.entry.id) as { storage_key: string } | undefined
    return { entry: body.entry, key: row!.storage_key }
  }

  it('keeps the overwritten bytes, restores them and frees the superseded object', async () => {
    const first = await uploadSmall(h, 'versions.txt', 'v1')
    const second = await overwrite(h, 'versions.txt', 'version two')

    const listed = await request(h, 'GET', `/api/clouddrive/files/${second.entry.id}/versions`)
    expect(listed.status).toBe(200)
    const versions = await listed.json() as { versions: { version: number; size: number }[] }
    expect(versions.versions).toEqual([{ version: 1, size: 2, mime: 'text/plain', createdAt: expect.any(Number) }])
    expect(h.bucket.objects.has(first.key)).toBe(true)

    const live = await request(h, 'GET', `/api/clouddrive/files/${second.entry.id}/content`)
    expect(await live.text()).toBe('version two')
    expect(live.headers.get('cache-control')).toBe('private, no-store')
    const versioned = await request(h, 'GET', `/api/clouddrive/files/${second.entry.id}/content?v=${second.entry.modifiedAt}`)
    expect(versioned.headers.get('cache-control')).toContain('immutable')
    expect(await versioned.text()).toBe('version two')

    const restored = await request(h, 'POST', `/api/clouddrive/files/${second.entry.id}/versions/1/restore`, {
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(restored.status).toBe(200)
    const restoredBody = await restored.json() as { entry: { size: number } }
    expect(restoredBody.entry.size).toBe(2)
    expect(await (await request(h, 'GET', `/api/clouddrive/files/${second.entry.id}/content`)).text()).toBe('v1')

    const afterRestore = await request(h, 'GET', `/api/clouddrive/files/${second.entry.id}/versions`)
    const remaining = await afterRestore.json() as { versions: { version: number; size: number }[] }
    expect(remaining.versions).toEqual([{ version: 2, size: 11, mime: 'text/plain', createdAt: expect.any(Number) }])

    const deleted = await request(h, 'DELETE', `/api/clouddrive/files/${second.entry.id}/versions/2`)
    expect(deleted.status).toBe(200)
    expect(h.bucket.objects.has(second.key)).toBe(false)
    expect(h.bucket.objects.has(first.key)).toBe(true)
  })

  it('keeps only the newest ten versions', async () => {
    await uploadSmall(h, 'rolling.txt', 'v0')
    for (let index = 1; index <= 11; index += 1) {
      await overwrite(h, 'rolling.txt', `value-${index}`)
    }
    const listed = await request(h, 'GET', `/api/clouddrive/files/${(await newestFile(h, 'rolling.txt')).id}/versions`)
    const versions = await listed.json() as { versions: { version: number }[] }
    expect(versions.versions).toHaveLength(10)
    expect(versions.versions[0]!.version).toBe(11)
    expect(versions.versions[9]!.version).toBe(2)
  })

  async function newestFile(h: Harness, name: string): Promise<{ id: string }> {
    return h.sqlite.prepare(
      `SELECT id FROM CloudDrive_files WHERE user_id = ? AND name = ? AND deleted_at IS NULL`,
    ).get(USER_A, name) as { id: string }
  }

  it('reports an unfinished session so the reader can continue it', async () => {
    const init = await (await initUpload(h, { parentPath: '/', name: 'resume.txt', size: 6, mime: 'text/plain' })).json() as { session: { id: string; strategy: string } }
    const put = await request(h, 'PUT', `/api/clouddrive/uploads/${init.session.id}/content`, { body: 'first ' })
    expect(put.status).toBe(200)

    const read = await (await request(h, 'GET', `/api/clouddrive/uploads/${init.session.id}`)).json() as {
      session: { id: string; name: string; size: number; strategy: string; uploadedParts: number[]; totalParts: number }
    }
    expect(read.session.id).toBe(init.session.id)
    expect(read.session.name).toBe('resume.txt')
    expect(read.session.size).toBe(6)
    // A direct session holds no parts, which is the answer the resumer needs to not skip anything.
    expect(read.session.uploadedParts).toEqual([])
    expect(read.session.strategy).toBe('direct')
    expect(read.session.totalParts).toBe(0)

    const other = await request(h, 'GET', `/api/clouddrive/uploads/${init.session.id}`, {}, USER_B)
    expect(other.status).toBe(404)

    expect((await request(h, 'POST', `/api/clouddrive/uploads/${init.session.id}/abort`)).status).toBe(200)
    const gone = await request(h, 'GET', `/api/clouddrive/uploads/${init.session.id}`)
    expect(gone.status).toBe(404)
  })
})
