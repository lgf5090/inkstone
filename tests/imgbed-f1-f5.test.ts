// @vitest-environment node
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { SCHEMA_MIGRATIONS, SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { IMGBED_SETTINGS_DEFAULTS, parseUploadSettings } from '../src/shared/imgbed/settings'
import { imgbedManageRoutes } from '../src/worker/imgbed/manage'
import { stripImageMetadata } from '../src/worker/imgbed/metadata'
import { imgbedSettingsRoutes } from '../src/worker/imgbed/settings-routes'
import { getSettingsGroup, saveSettingsGroup, upsertUploadPart } from '../src/worker/imgbed/store'
import { imgbedUploadRoutes } from '../src/worker/imgbed/upload-routes'
import { sha256 } from '../src/worker/imgbed/upload-guard'
import { createToken } from '../src/worker/imgbed/tokens'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'
import type { AppBindings } from '../src/worker/env'

function setup() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const db = makeD1(sqlite)
  const files = testR2Bucket()
  const env = testBindings(db, { FILES: files })
  const app = new Hono<AppBindings>()
  app.use('*', async (c, next) => {
    if (c.req.header('x-test-user') === 'owner') c.set('user', { id: 'owner', username: 'owner', name: 'owner', avatarUrl: '', login: 'owner', role: 'owner', createdAt: 1, settingsRaw: '' })
    await next()
  })
  app.onError((error, c) => errorResponse(c, error))
  app.route('/api/imgbed', imgbedSettingsRoutes)
  app.route('/api/imgbed', imgbedUploadRoutes)
  app.route('/api/imgbed', imgbedManageRoutes)
  return { db, env, app, files }
}

async function token(db: D1Database, scopes: Array<'upload' | 'delete' | 'manage'> = ['upload']) {
  return (await createToken(db, { name: scopes.join('-'), scopes, expiresAt: null, autoDelete: false, createdBy: 'owner' })).token
}

function concat(...chunks: number[][]): Uint8Array {
  return new Uint8Array(chunks.flat())
}

function jpegSegment(marker: number, text: string): number[] {
  const payload = [...new TextEncoder().encode(text)]
  const length = payload.length + 2
  return [0xff, marker, length >> 8, length & 0xff, ...payload]
}

function pngChunk(type: string, data: number[]): number[] {
  const length = data.length
  return [length >>> 24, (length >>> 16) & 0xff, (length >>> 8) & 0xff, length & 0xff,
    ...new TextEncoder().encode(type), ...data, 0, 0, 0, 0]
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const JPEG = concat(
  [0xff, 0xd8],
  jpegSegment(0xe1, 'Exif GPS secret'),
  jpegSegment(0xed, 'Photoshop secret'),
  [0xff, 0xda, 0, 2],
  [0xff, 0xd9],
)
const PNG = concat(
  PNG_SIGNATURE,
  pngChunk('IHDR', new Array(13).fill(0)),
  pngChunk('eXIf', [...new TextEncoder().encode('GPS secret')]),
  pngChunk('tEXt', [...new TextEncoder().encode('Author\u0000secret')]),
  pngChunk('zTXt', [...new TextEncoder().encode('compressed secret')]),
  pngChunk('iTXt', [...new TextEncoder().encode('international secret')]),
  pngChunk('IDAT', [1, 2, 3]),
  pngChunk('IEND', []),
)

async function upload(app: Hono<AppBindings>, env: AppBindings['Bindings'], bearer: string, file: File) {
  const form = new FormData()
  form.append('file', file)
  return app.request('/api/imgbed/upload?uploadChannel=cfr2', {
    method: 'POST', headers: { authorization: `Bearer ${bearer}` }, body: form,
  }, env)
}

describe('imgbed F-1 upload type and metadata policy', () => {
  it('adds the checksum column and lookup index in migration 489', () => {
    const migrations = SCHEMA_MIGRATIONS.filter((migration) => migration.version === 489)
    expect(migrations).toHaveLength(1)
    const sqlite = new DatabaseSync(':memory:')
    sqlite.exec('CREATE TABLE imgbed_files (id TEXT PRIMARY KEY, file_size_bytes INTEGER NOT NULL)')
    for (const statement of migrations[0]!.statements) sqlite.exec(statement)
    const columns = sqlite.prepare('PRAGMA table_info(imgbed_files)').all() as { name: string; type: string }[]
    expect(columns).toContainEqual(expect.objectContaining({ name: 'sha256', type: 'TEXT' }))
    expect(sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_imgbed_files_sha256'").get()).toBeTruthy()
  })

  it('defaults to every known extension with metadata stripping disabled', () => {
    expect(IMGBED_SETTINGS_DEFAULTS.upload.allowedFileTypes).toEqual(expect.arrayContaining(['jpg', 'png', 'txt', 'pdf', 'zip']))
    expect(IMGBED_SETTINGS_DEFAULTS.upload.stripMetadata).toBe(false)
    expect(parseUploadSettings({ allowedFileTypes: [' .PNG ', 'jpg', 'PNG'], stripMetadata: true })).toMatchObject({
      allowedFileTypes: ['png', 'jpg'], stripMetadata: true,
    })
    expect(() => parseUploadSettings({ allowedFileTypes: 'png,jpg' })).toThrow()
    expect(() => parseUploadSettings({ allowedFileTypes: ['../png'] })).toThrow()
  })

  it('rejects disallowed extensions and content that disagrees with the extension', async () => {
    const { db, env, app } = setup()
    await saveSettingsGroup(db, 'upload', { ...IMGBED_SETTINGS_DEFAULTS.upload, allowedFileTypes: ['txt'] })
    const bearer = await token(db)
    const disallowed = await upload(app, env, bearer, new File([PNG.slice().buffer], 'photo.png', { type: 'image/png' }))
    expect(disallowed.status).toBe(415)
    const mismatch = await upload(app, env, bearer, new File(['<html>secret</html>'], 'photo.txt', { type: 'text/plain' }))
    expect(mismatch.status).toBe(415)
    const valid = await upload(app, env, bearer, new File(['hello'], 'note.txt', { type: 'text/plain' }))
    expect(valid.status).toBe(200)
  })

  it('validates multipart init, first-part content and complete metadata', async () => {
    const { db, env, app } = setup()
    const created = await createToken(db, { name: 'upload', scopes: ['upload'], expiresAt: null, autoDelete: false, createdBy: 'owner' })
    const headers = { authorization: `Bearer ${created.token}`, 'content-type': 'application/json' }
    const disallowed = await app.request('/api/imgbed/uploads/init', {
      method: 'POST', headers, body: JSON.stringify({ fileName: 'program.exe', fileType: 'application/octet-stream', size: 5, channel: 'cfr2' }),
    }, env)
    expect(disallowed.status).toBe(415)
    const init = await app.request('/api/imgbed/uploads/init', {
      method: 'POST', headers, body: JSON.stringify({ fileName: 'photo.png', fileType: 'image/png', size: 5, channel: 'cfr2' }),
    }, env)
    expect(init.status).toBe(200)
    const session = await init.json() as { uploadId: string }
    const part = await app.request(`/api/imgbed/uploads/${session.uploadId}/parts/0`, {
      method: 'PUT', headers: { authorization: `Bearer ${created.token}` }, body: new TextEncoder().encode('<html>'),
    }, env)
    expect(part.status).toBe(415)

    await db.prepare(`INSERT INTO imgbed_upload_sessions
      (id, actor_key, file_name, file_type, folder, name_type, channel, channel_name, channel_id, declared_size,
       total_parts, part_size, remote_upload_id, object_key, status, file_id, created_at, expires_at)
      VALUES ('bad-complete', ?1, 'photo.png', 'text/html', '', 'default', 'cfr2', 'R2_env', 'env_cfr2_00000000000000000000', 1,
       1, 16777216, '', '', 'uploading', 'bad-complete.png', 1, ?2)`)
      .bind(`token:${created.record.id}`, Date.now() + 60_000).run()
    await upsertUploadPart(db, 'bad-complete', { index: 0, partNumber: 1, etag: 'e', fileId: null, messageId: null, size: 1 })
    const complete = await app.request('/api/imgbed/uploads/bad-complete/complete', {
      method: 'POST', headers: { authorization: `Bearer ${created.token}` },
    }, env)
    expect(complete.status).toBe(415)
  })

  it('removes JPEG APP1/APP13 and PNG eXIf/tEXt segments only when enabled', async () => {
    const strippedJpeg = stripImageMetadata(JPEG, 'image/jpeg')
    expect(new TextDecoder().decode(strippedJpeg)).not.toContain('secret')
    expect([...strippedJpeg]).toEqual([0xff, 0xd8, 0xff, 0xda, 0, 2, 0xff, 0xd9])
    const strippedPng = stripImageMetadata(PNG, 'image/png')
    expect(new TextDecoder().decode(strippedPng)).not.toContain('secret')
    expect(new TextDecoder().decode(strippedPng)).not.toContain('eXIf')
    expect(new TextDecoder().decode(strippedPng)).not.toContain('tEXt')
    expect(new TextDecoder().decode(strippedPng)).not.toContain('zTXt')
    expect(new TextDecoder().decode(strippedPng)).not.toContain('iTXt')

    const { db, env, app, files } = setup()
    const bearer = await token(db)
    const original = await upload(app, env, bearer, new File([PNG.slice().buffer], 'original.png', { type: 'image/png' }))
    expect(original.status).toBe(200)
    const first = (await original.json() as [{ id: string }])[0]!
    const firstRow = await db.prepare('SELECT object_key FROM imgbed_files WHERE id = ?1').bind(first.id).first<{ object_key: string }>()
    expect(files.objects.get(firstRow!.object_key)).toEqual(PNG)

    await saveSettingsGroup(db, 'upload', { ...IMGBED_SETTINGS_DEFAULTS.upload, stripMetadata: true })
    const stripped = await upload(app, env, bearer, new File([PNG.slice().buffer], 'stripped.png', { type: 'image/png' }))
    expect(stripped.status).toBe(200)
    const second = (await stripped.json() as [{ id: string }])[0]!
    const secondRow = await db.prepare('SELECT object_key FROM imgbed_files WHERE id = ?1').bind(second.id).first<{ object_key: string }>()
    expect(files.objects.get(secondRow!.object_key)).toEqual(strippedPng)
  })

  it('strips leading metadata from the first part of a multi-part upload', async () => {
    const { db, env, app, files } = setup()
    const partSize = 5 * 1024 * 1024
    await saveSettingsGroup(db, 'upload', { ...IMGBED_SETTINGS_DEFAULTS.upload, stripMetadata: true, partSizeMB: 5 })
    const bearer = await token(db)
    const textChunk = pngChunk('tEXt', [...new TextEncoder().encode('Author\u0000secret')])
    const head = concat(PNG_SIGNATURE, pngChunk('IHDR', new Array(13).fill(0)), textChunk)
    const idatLength = partSize
    const total = head.length + 12 + idatLength + 12
    const bytes = new Uint8Array(total)
    bytes.set(head, 0)
    let cursor = head.length
    bytes[cursor] = (idatLength >>> 24) & 0xff
    bytes[cursor + 1] = (idatLength >>> 16) & 0xff
    bytes[cursor + 2] = (idatLength >>> 8) & 0xff
    bytes[cursor + 3] = idatLength & 0xff
    bytes.set(new TextEncoder().encode('IDAT'), cursor + 4)
    cursor += 12 + idatLength
    bytes.set(new TextEncoder().encode('IEND'), cursor + 4)
    expect(bytes.length).toBeGreaterThan(partSize)

    const init = await app.request('/api/imgbed/uploads/init', {
      method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({ fileName: 'large.png', fileType: 'image/png', size: bytes.length, channel: 'cfr2' }),
    }, env)
    expect(init.status).toBe(200)
    const session = await init.json() as { uploadId: string; partSize: number; totalParts: number }
    expect(session).toMatchObject({ partSize, totalParts: 2 })
    for (let index = 0; index < session.totalParts; index++) {
      const part = await app.request(`/api/imgbed/uploads/${session.uploadId}/parts/${index}`, {
        method: 'PUT', headers: { authorization: `Bearer ${bearer}` }, body: bytes.slice(index * partSize, Math.min((index + 1) * partSize, bytes.length)),
      }, env)
      expect(part.status).toBe(200)
    }
    const complete = await app.request(`/api/imgbed/uploads/${session.uploadId}/complete`, {
      method: 'POST', headers: { authorization: `Bearer ${bearer}` },
    }, env)
    expect(complete.status).toBe(200)
    const row = await db.prepare('SELECT object_key, file_size_bytes FROM imgbed_files').first<{ object_key: string; file_size_bytes: number }>()
    const stored = files.objects.get(row!.object_key)!
    expect(row?.file_size_bytes).toBe(bytes.length - textChunk.length)
    expect(stored.length).toBe(row!.file_size_bytes)
    expect(new TextDecoder().decode(stored.subarray(0, 4096))).not.toContain('secret')
  })

  it('strips metadata from multipart bytes and records the stored size', async () => {
    const { db, env, app, files } = setup()
    await saveSettingsGroup(db, 'upload', { ...IMGBED_SETTINGS_DEFAULTS.upload, stripMetadata: true })
    const bearer = await token(db)
    const init = await app.request('/api/imgbed/uploads/init', {
      method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({ fileName: 'chunk.png', fileType: 'image/png', size: PNG.length, channel: 'cfr2' }),
    }, env)
    const session = await init.json() as { uploadId: string }
    const part = await app.request(`/api/imgbed/uploads/${session.uploadId}/parts/0`, {
      method: 'PUT', headers: { authorization: `Bearer ${bearer}` }, body: PNG.slice().buffer,
    }, env)
    expect(part.status).toBe(200)
    const complete = await app.request(`/api/imgbed/uploads/${session.uploadId}/complete`, {
      method: 'POST', headers: { authorization: `Bearer ${bearer}` },
    }, env)
    expect(complete.status).toBe(200)
    const row = await db.prepare('SELECT object_key, file_size_bytes, sha256 FROM imgbed_files').first<{ object_key: string; file_size_bytes: number; sha256: string | null }>()
    expect(row?.file_size_bytes).toBe(stripImageMetadata(PNG, 'image/png').length)
    expect(row?.sha256).toBeNull()
    expect(files.objects.get(row!.object_key)).toEqual(stripImageMetadata(PNG, 'image/png'))
  })

  it('persists the new upload settings through the settings API', async () => {
    const { db, env, app } = setup()
    const response = await app.request('/api/imgbed/settings/upload', {
      method: 'PUT', headers: { 'x-test-user': 'owner', 'content-type': 'application/json' },
      body: JSON.stringify({ allowedFileTypes: ['PNG', '.txt'], stripMetadata: true }),
    }, env)
    expect(response.status).toBe(200)
    expect(await getSettingsGroup(db, 'upload')).toMatchObject({ allowedFileTypes: ['png', 'txt'], stripMetadata: true })
    const invalid = await app.request('/api/imgbed/settings/upload', {
      method: 'PUT', headers: { 'x-test-user': 'owner', 'content-type': 'application/json' },
      body: JSON.stringify({ allowedFileTypes: ['image/png'] }),
    }, env)
    expect(invalid.status).toBe(400)
  })
})

describe('imgbed F-5 single-upload checksum deduplication', () => {
  it('returns the existing id without a second row or object and remains safe to delete', async () => {
    const { db, env, app, files } = setup()
    const uploader = await token(db)
    const first = await upload(app, env, uploader, new File(['same content'], 'first.txt', { type: 'text/plain' }))
    const firstResult = (await first.json() as [{ id: string }])[0]!
    const second = await upload(app, env, uploader, new File(['same content'], 'second.txt', { type: 'text/plain' }))
    const secondResult = (await second.json() as [{ id: string }])[0]!
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(secondResult.id).toBe(firstResult.id)
    expect(files.objects.size).toBe(1)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM imgbed_files').first<{ n: number }>()).toEqual({ n: 1 })
    const row = await db.prepare('SELECT sha256 FROM imgbed_files WHERE id = ?1').bind(firstResult.id).first<{ sha256: string }>()
    expect(row?.sha256).toBe(await sha256(new TextEncoder().encode('same content')))

    const deleter = await token(db, ['delete'])
    const deleted = await app.request('/api/imgbed/manage/files/delete', {
      method: 'POST', headers: { authorization: `Bearer ${deleter}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [firstResult.id] }),
    }, env)
    expect(deleted.status).toBe(200)
    expect(files.objects.size).toBe(1)
    expect(await db.prepare('SELECT deleted_at FROM imgbed_files WHERE id = ?1').bind(firstResult.id).first()).not.toBeNull()
    const purged = await app.request('/api/imgbed/manage/trash', {
      method: 'DELETE', headers: { authorization: `Bearer ${deleter}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [firstResult.id] }),
    }, env)
    expect(purged.status).toBe(200)
    expect(files.objects.size).toBe(0)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM imgbed_files').first<{ n: number }>()).toEqual({ n: 0 })
  })

  it('does not reuse a checksum that only exists in the trash', async () => {
    const { db, env, app, files } = setup()
    const bearer = await token(db, ['upload', 'delete'])
    const first = (await (await upload(app, env, bearer, new File(['same content'], 'first.txt', { type: 'text/plain' }))).json() as [{ id: string }])[0]!
    await app.request('/api/imgbed/manage/files/delete', {
      method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ids: [first.id] }),
    }, env)
    const second = (await (await upload(app, env, bearer, new File(['same content'], 'second.txt', { type: 'text/plain' }))).json() as [{ id: string }])[0]!
    expect(second.id).not.toBe(first.id)
    expect(files.objects.size).toBe(2)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM imgbed_files').first<{ n: number }>()).toEqual({ n: 2 })
  })

  it('does not deduplicate different content or blocked records', async () => {
    const { db, env, app } = setup()
    const bearer = await token(db)
    const first = (await (await upload(app, env, bearer, new File(['aaaa'], 'a.txt', { type: 'text/plain' }))).json() as [{ id: string }])[0]!
    const second = (await (await upload(app, env, bearer, new File(['bbbb'], 'b.txt', { type: 'text/plain' }))).json() as [{ id: string }])[0]!
    expect(second.id).not.toBe(first.id)
    await db.prepare("UPDATE imgbed_files SET list_type = 'Block' WHERE id = ?1").bind(first.id).run()
    const third = (await (await upload(app, env, bearer, new File(['aaaa'], 'c.txt', { type: 'text/plain' }))).json() as [{ id: string }])[0]!
    expect(third.id).not.toBe(first.id)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM imgbed_files').first<{ n: number }>()).toEqual({ n: 3 })
  })

  it('stores null checksums for completed chunked uploads', async () => {
    const { db, env, app } = setup()
    const bearer = await token(db)
    const init = await app.request('/api/imgbed/uploads/init', {
      method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({ fileName: 'chunk.txt', fileType: 'text/plain', size: 5, channel: 'cfr2' }),
    }, env)
    const session = await init.json() as { uploadId: string }
    const part = await app.request(`/api/imgbed/uploads/${session.uploadId}/parts/0`, {
      method: 'PUT', headers: { authorization: `Bearer ${bearer}` }, body: new TextEncoder().encode('hello'),
    }, env)
    expect(part.status).toBe(200)
    const complete = await app.request(`/api/imgbed/uploads/${session.uploadId}/complete`, {
      method: 'POST', headers: { authorization: `Bearer ${bearer}` },
    }, env)
    expect(complete.status).toBe(200)
    expect(await db.prepare('SELECT sha256 FROM imgbed_files').first<{ sha256: string | null }>()).toEqual({ sha256: null })
  })
})
