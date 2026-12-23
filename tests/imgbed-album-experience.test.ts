// @vitest-environment node
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import type { AppBindings } from '../src/worker/env'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { imgbedAlbumRoutes } from '../src/worker/imgbed/album-routes'
import { imgbedPublicRoutes } from '../src/worker/imgbed/public-routes'
import { insertFile } from '../src/worker/imgbed/store'
import { deleteFileRows, restoreTrashFiles, softDeleteFiles } from '../src/worker/imgbed/imgbed-store-files'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'

function setup() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  if (!sqlite.prepare('PRAGMA table_info(imgbed_files)').all().some((row) => (row as { name: string }).name === 'gallery_published')) {
    sqlite.exec('ALTER TABLE imgbed_files ADD COLUMN gallery_published INTEGER NOT NULL DEFAULT 1')
  }
  const albumColumns = sqlite.prepare('PRAGMA table_info(imgbed_albums)').all().map((row) => (row as { name: string }).name)
  if (!albumColumns.includes('cover_file_id')) sqlite.exec('ALTER TABLE imgbed_albums ADD COLUMN cover_file_id TEXT')
  const fileColumns = sqlite.prepare('PRAGMA table_info(imgbed_album_files)').all().map((row) => (row as { name: string }).name)
  if (!fileColumns.includes('position')) sqlite.exec('ALTER TABLE imgbed_album_files ADD COLUMN position INTEGER NOT NULL DEFAULT 0')
  const db = makeD1(sqlite)
  const bucket = testR2Bucket()
  const env = testBindings(db, { FILES: bucket })
  const app = new Hono<AppBindings>()
  app.use('*', async (c, next) => {
    if (c.req.header('x-test-user') === 'owner') c.set('user', { id: 'owner', username: 'owner', name: 'owner', avatarUrl: '', login: 'owner', role: 'owner', createdAt: 1, settingsRaw: '' })
    await next()
  })
  app.onError((error, c) => errorResponse(c, error))
  app.route('/api/imgbed', imgbedAlbumRoutes)
  app.route('/api/imgbed', imgbedPublicRoutes)
  return { db, bucket, env, app, headers: { 'x-test-user': 'owner', 'content-type': 'application/json' } }
}

async function seed(db: D1Database, bucket: ReturnType<typeof testR2Bucket>, id: string): Promise<void> {
  const key = `imgbed/${id}`
  bucket.objects.set(key, new TextEncoder().encode(id))
  bucket.types.set(key, 'image/png')
  await insertFile(db, { id, objectKey: key, fileName: id, fileType: 'image/png', sizeBytes: id.length, width: null, height: null, uploadIp: null, uploadAddress: null, source: 'cfr2', channel: 'CloudflareR2', channelName: 'R2', channelId: 'r2', uploaderId: 'owner', createdAt: 1 })
}

function json(body: unknown): RequestInit {
  return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
}

describe('imgbed album cover and ordering', () => {
  it('persists complete ordering, validates cover membership and exposes the public cover', async () => {
    const { db, bucket, env, app, headers } = setup()
    await seed(db, bucket, 'one.png')
    await seed(db, bucket, 'two.png')
    const created = await app.request('/api/imgbed/manage/albums', { ...json({ name: 'Trip' }), headers }, env)
    const { album } = await created.json() as { album: { id: string } }
    await app.request(`/api/imgbed/manage/albums/${album.id}/files`, { ...json({ ids: ['one.png', 'two.png'] }), headers }, env)

    const ordered = await app.request(`/api/imgbed/manage/albums/${album.id}/files/order`, { method: 'PUT', headers, body: JSON.stringify({ ids: ['two.png', 'one.png'] }) }, env)
    expect(ordered.status).toBe(200)
    expect((await ordered.json() as { files: { id: string }[] }).files.map((file) => file.id)).toEqual(['two.png', 'one.png'])
    const detail = await app.request(`/api/imgbed/manage/albums/${album.id}`, { headers }, env)
    expect((await detail.json() as { files: { id: string }[] }).files.map((file) => file.id)).toEqual(['two.png', 'one.png'])

    const invalidCover = await app.request(`/api/imgbed/manage/albums/${album.id}/cover`, { method: 'PUT', headers, body: JSON.stringify({ fileId: 'outside.png' }) }, env)
    expect(invalidCover.status).toBe(400)
    const cover = await app.request(`/api/imgbed/manage/albums/${album.id}/cover`, { method: 'PUT', headers, body: JSON.stringify({ fileId: 'one.png' }) }, env)
    expect((await cover.json() as { album: { coverFileId: string } }).album.coverFileId).toBe('one.png')

    const share = await app.request(`/api/imgbed/manage/albums/${album.id}/share`, { ...json({}), headers }, env)
    const { token } = await share.json() as { token: string }
    const publicAlbum = await app.request(`/api/imgbed/public/album?token=${token}`, {}, env)
    expect((await publicAlbum.json() as { album: { coverFileId: string } }).album.coverFileId).toBe('one.png')

    const incomplete = await app.request(`/api/imgbed/manage/albums/${album.id}/files/order`, { method: 'PUT', headers, body: JSON.stringify({ ids: ['one.png'] }) }, env)
    expect(incomplete.status).toBe(409)
    await app.request(`/api/imgbed/manage/albums/${album.id}/files`, { method: 'DELETE', headers, body: JSON.stringify({ ids: ['one.png'] }) }, env)
    const cleared = await app.request(`/api/imgbed/manage/albums/${album.id}`, { headers }, env)
    expect((await cleared.json() as { album: { coverFileId: string | null } }).album.coverFileId).toBeNull()
  })

  it('clears dangling album covers and excludes soft-deleted files from counts', async () => {
    const { db, bucket, env, app, headers } = setup()
    await seed(db, bucket, 'one.png')
    await seed(db, bucket, 'two.png')
    const created = await app.request('/api/imgbed/manage/albums', { ...json({ name: 'Trip' }), headers }, env)
    const { album } = await created.json() as { album: { id: string } }
    await app.request(`/api/imgbed/manage/albums/${album.id}/files`, { ...json({ ids: ['one.png', 'two.png'] }), headers }, env)
    await app.request(`/api/imgbed/manage/albums/${album.id}/cover`, { method: 'PUT', headers, body: JSON.stringify({ fileId: 'one.png' }) }, env)
    const share = await app.request(`/api/imgbed/manage/albums/${album.id}/share`, { ...json({}), headers }, env)
    const { token } = await share.json() as { token: string }

    await softDeleteFiles(db, ['one.png'], Date.now())
    const softDeleted = await app.request(`/api/imgbed/manage/albums/${album.id}`, { headers }, env)
    const softAlbum = (await softDeleted.json() as { album: { coverFileId: string | null; fileCount: number } }).album
    expect(softAlbum.coverFileId).toBeNull()
    expect(softAlbum.fileCount).toBe(1)
    const listed = await app.request('/api/imgbed/manage/albums', { headers }, env)
    const listAlbum = (await listed.json() as { albums: { id: string; coverFileId: string | null; fileCount: number }[] }).albums.find((item) => item.id === album.id)
    expect(listAlbum).toMatchObject({ coverFileId: null, fileCount: 1 })
    const publicAlbum = await app.request(`/api/imgbed/public/album?token=${token}`, {}, env)
    expect((await publicAlbum.json() as { album: { coverFileId: string | null } }).album.coverFileId).toBeNull()

    await restoreTrashFiles(db, ['one.png'], Date.now())
    const restored = await app.request(`/api/imgbed/manage/albums/${album.id}`, { headers }, env)
    expect((await restored.json() as { album: { coverFileId: string | null; fileCount: number } }).album).toMatchObject({ coverFileId: null, fileCount: 2 })
    await app.request(`/api/imgbed/manage/albums/${album.id}/cover`, { method: 'PUT', headers, body: JSON.stringify({ fileId: 'one.png' }) }, env)
    await deleteFileRows(db, ['one.png'])
    const purged = await app.request(`/api/imgbed/manage/albums/${album.id}`, { headers }, env)
    expect((await purged.json() as { album: { coverFileId: string | null; fileCount: number } }).album).toMatchObject({ coverFileId: null, fileCount: 1 })
  })
})
