// @vitest-environment node
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'
import { createToken } from '../src/worker/imgbed/tokens'
import { imgbedManageRoutes } from '../src/worker/imgbed/manage'
import { insertFile } from '../src/worker/imgbed/store'
import type { AppBindings } from '../src/worker/env'

function setup() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const db = makeD1(sqlite)
  const bucket = testR2Bucket()
  const env = testBindings(db, { FILES: bucket })
  const app = new Hono<AppBindings>()
  app.onError((error, c) => errorResponse(c, error))
  app.route('/api/imgbed', imgbedManageRoutes)
  return { db, env, app, bucket }
}

async function token(db: D1Database) {
  return (await createToken(db, { name: 'restore', scopes: ['manage'], expiresAt: null, autoDelete: false, createdBy: 'owner' })).token
}

function rawFile(id: string) {
  return {
    id, objectKey: '', fileName: id.split('/').pop(), fileType: 'image/png', sizeBytes: 0, sha256: null,
    width: null, height: null, uploadIp: null, uploadAddress: null, listType: 'None', label: 'None',
    directory: '', source: 'external', externalLink: 'https://example.com/x.png', channel: 'External',
    channelName: 'External', channelId: 'external', isChunked: false, parts: null, uploaderId: null,
    createdAt: 100, updatedAt: 200, favorite: false, pinned: false, tags: [],
  }
}

describe('imgbed backup restore', () => {
  it('rejects more than 50 files instead of silently truncating', async () => {
    const { db, env, app } = setup()
    const bearer = await token(db)
    const response = await app.request('/api/imgbed/manage/restore', {
      method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({ format: 'inkstone-imgbed-backup', version: 1, files: Array.from({ length: 51 }, (_, index) => rawFile(`a/${index}.png`)) }),
    }, env)
    expect(response.status).toBe(413)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM imgbed_files').first<{ n: number }>()).toEqual({ n: 0 })
  })

  it('returns per-file errors while restoring valid records', async () => {
    const { db, env, app } = setup()
    const bearer = await token(db)
    const response = await app.request('/api/imgbed/manage/restore', {
      method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({ format: 'inkstone-imgbed-backup', version: 1, files: [rawFile(''), rawFile('valid.png')] }),
    }, env)
    expect(response.status).toBe(207)
    const body = await response.json() as { restoredFiles: number; failedFiles: number; fileErrors: { id: string; error: string }[] }
    expect(body.restoredFiles).toBe(1)
    expect(body.failedFiles).toBe(1)
    expect(body.fileErrors[0]?.error).toBe('invalid id')
    expect(await db.prepare("SELECT id FROM imgbed_files WHERE id = 'valid.png'").first()).toBeTruthy()
  })

  it('restores timestamps and false favorite/pinned values faithfully', async () => {
    const { db, env, app } = setup()
    await insertFile(db, {
      id: 'same.png', objectKey: '', fileName: 'same.png', fileType: 'image/png', sizeBytes: 0,
      width: null, height: null, uploadIp: null, uploadAddress: null, source: 'external',
      externalLink: 'https://example.com/old.png', channel: 'External', channelName: 'External', channelId: 'external',
      uploaderId: null, createdAt: 1, listType: 'None', label: 'None',
    })
    await db.prepare("UPDATE imgbed_files SET favorite = 1, pinned = 1, updated_at = 2 WHERE id = 'same.png'").run()
    const bearer = await token(db)
    const response = await app.request('/api/imgbed/manage/restore', {
      method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({ format: 'inkstone-imgbed-backup', version: 1, files: [rawFile('same.png')] }),
    }, env)
    expect(response.status).toBe(200)
    const row = await db.prepare("SELECT created_at, updated_at, favorite, pinned FROM imgbed_files WHERE id = 'same.png'").first()
    expect(row).toEqual({ created_at: 100, updated_at: 200, favorite: 0, pinned: 0 })
  })

  it('round-trips file checksums and access stats through metadata backup and restore', async () => {
    const { db, env, app } = setup()
    const checksum = 'a'.repeat(64)
    await insertFile(db, {
      id: 'checksum.png', objectKey: '', fileName: 'checksum.png', fileType: 'image/png', sizeBytes: 3, sha256: checksum,
      width: null, height: null, uploadIp: null, uploadAddress: null, source: 'external',
      externalLink: 'https://example.com/checksum.png', channel: 'External', channelName: 'External', channelId: 'external',
      uploaderId: null, viewCount: 20, bandwidthBytes: 120, createdAt: 1,
    })
    const bearer = await token(db)
    const backupResponse = await app.request('/api/imgbed/manage/backup', { headers: { authorization: `Bearer ${bearer}` } }, env)
    expect(backupResponse.status).toBe(200)
    const backup = await backupResponse.json() as { files: { sha256: string | null; viewCount: number; bandwidthBytes: number }[] }
    expect(backup.files[0]).toMatchObject({ sha256: checksum, viewCount: 20, bandwidthBytes: 120 })
    await db.prepare('UPDATE imgbed_files SET sha256 = NULL, view_count = 0, bandwidth_bytes = 0 WHERE id = ?1').bind('checksum.png').run()
    const restored = await app.request('/api/imgbed/manage/restore', {
      method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify(backup),
    }, env)
    expect(restored.status).toBe(200)
    expect(await db.prepare('SELECT sha256, view_count, bandwidth_bytes FROM imgbed_files WHERE id = ?1').bind('checksum.png').first())
      .toEqual({ sha256: checksum, view_count: 20, bandwidth_bytes: 120 })
  })

  it('backs up relational metadata without capability secrets and restores it safely', async () => {
    const { db, env, app, bucket } = setup()
    const bytes = new TextEncoder().encode('object-bytes')
    bucket.objects.set('imgbed/images/photo.png', bytes)
    bucket.types.set('imgbed/images/photo.png', 'image/png')
    bucket.objects.set('imgbed/thumbnails/photo.webp', new TextEncoder().encode('thumbnail'))
    bucket.types.set('imgbed/thumbnails/photo.webp', 'image/webp')
    await insertFile(db, {
      id: 'photo.png', objectKey: 'imgbed/images/photo.png', thumbnailKey: 'imgbed/thumbnails/photo.webp',
      fileName: 'photo.png', fileType: 'image/png', category: 'images', sizeBytes: bytes.byteLength,
      width: null, height: null, uploadIp: null, uploadAddress: null, source: 'cfr2',
      channel: 'CloudflareR2', channelName: 'R2_env', channelId: 'env_cfr2_00000000000000000000', uploaderId: null, createdAt: 1,
    })
    await db.prepare("INSERT INTO imgbed_albums (id, name, description, share_token_hash, share_password_hash, share_expires_at, created_at, updated_at) VALUES ('album1', 'Trips', '', 'secret-token-hash', 'secret-password-hash', NULL, 1, 2)").run()
    await db.prepare("INSERT INTO imgbed_album_files (album_id, file_id, created_at) VALUES ('album1', 'photo.png', 3)").run()
    await db.prepare("INSERT INTO imgbed_share_tokens (id, token_hash, file_id, password_hash, created_at) VALUES ('share1', 'secret-token-hash', 'photo.png', 'secret-password-hash', 4)").run()
    await db.prepare("INSERT INTO imgbed_dav_directories (path, created_at, updated_at) VALUES ('empty', 5, 6)").run()
    await db.prepare("INSERT INTO imgbed_dav_properties (path, value, updated_at) VALUES ('empty', '{\"color\":{\"name\":\"Z:color\",\"value\":\"blue\",\"xmlns\":\"urn:test\"}}', 7)").run()

    const bearer = await token(db)
    const backupResponse = await app.request('/api/imgbed/manage/backup', { headers: { authorization: `Bearer ${bearer}` } }, env)
    expect(backupResponse.status).toBe(200)
    const rawBackup = await backupResponse.text()
    expect(rawBackup).not.toContain('secret-token-hash')
    expect(rawBackup).not.toContain('secret-password-hash')
    const backup = JSON.parse(rawBackup) as {
      version: number
      files: { category: string }[]
      objects: { fileId: string; thumbnailKey: string }[]
      shares: { id: string; hasPassword: boolean }[]
      albums: { id: string; hasPublicShare: boolean }[]
      albumFiles: unknown[]
      davDirectories: unknown[]
      davProperties: unknown[]
    }
    expect(backup.version).toBe(2)
    expect(backup.files[0]?.category).toBe('images')
    expect(backup.objects[0]).toMatchObject({ fileId: 'photo.png', thumbnailKey: 'imgbed/thumbnails/photo.webp' })
    expect(backup.shares[0]).toMatchObject({ id: 'share1', hasPassword: true })
    expect(backup.albums[0]).toMatchObject({ id: 'album1', hasPublicShare: true })

    const object = await app.request('/api/imgbed/manage/backup/object?id=photo.png', { headers: { authorization: `Bearer ${bearer}` } }, env)
    expect(object.status).toBe(200)
    expect(new TextDecoder().decode(new Uint8Array(await object.arrayBuffer()))).toBe('object-bytes')
    const thumbnail = await app.request('/api/imgbed/manage/backup/object?id=photo.png&thumbnail=1', { headers: { authorization: `Bearer ${bearer}` } }, env)
    expect(await thumbnail.text()).toBe('thumbnail')
    expect((await app.request('/api/imgbed/manage/backup/object?id=photo.png', {}, env)).status).toBe(401)

    await db.prepare('DELETE FROM imgbed_share_tokens').run()
    await db.prepare('DELETE FROM imgbed_album_files').run()
    await db.prepare('DELETE FROM imgbed_albums').run()
    await db.prepare('DELETE FROM imgbed_dav_properties').run()
    await db.prepare('DELETE FROM imgbed_dav_directories').run()
    const restored = await app.request('/api/imgbed/manage/restore', {
      method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: JSON.stringify(backup),
    }, env)
    expect(restored.status).toBe(200)
    expect(await db.prepare("SELECT share_token_hash, share_password_hash FROM imgbed_albums WHERE id = 'album1'").first())
      .toEqual({ share_token_hash: null, share_password_hash: '' })
    expect(await db.prepare("SELECT token_hash, password_hash, revoked_at FROM imgbed_share_tokens WHERE id = 'share1'").first())
      .toMatchObject({ token_hash: 'revoked:share1', password_hash: '' })
    expect(await db.prepare("SELECT COUNT(*) AS n FROM imgbed_album_files WHERE album_id = 'album1' AND file_id = 'photo.png'").first()).toEqual({ n: 1 })
    expect(await db.prepare("SELECT path FROM imgbed_dav_directories WHERE path = 'empty'").first()).toEqual({ path: 'empty' })
    expect(await db.prepare("SELECT value FROM imgbed_dav_properties WHERE path = 'empty'").first()).toBeTruthy()
  })

  it('reports invalid settings groups instead of swallowing them', async () => {
    const { db, env, app } = setup()
    const bearer = await token(db)
    const response = await app.request('/api/imgbed/manage/restore', {
      method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        format: 'inkstone-imgbed-backup', version: 1, files: [],
        settings: { page: { urlPrefix: 'not-a-url' }, upload: { maxFileSizeMB: 123 } },
      }),
    }, env)
    expect(response.status).toBe(207)
    const body = await response.json() as { restoredSettings: number; settingErrors: { group: string; error: string }[] }
    expect(body.restoredSettings).toBe(1)
    expect(body.settingErrors[0]?.group).toBe('page')
    const upload = await db.prepare("SELECT value FROM imgbed_settings WHERE key = 'upload'").first<{ value: string }>()
    expect(JSON.parse(upload!.value).maxFileSizeMB).toBe(123)
  })
})
