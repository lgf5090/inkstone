// @vitest-environment node
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import { SCHEMA_MIGRATIONS, SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { parseOthersSettings } from '../src/shared/imgbed/settings'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'
import { createToken } from '../src/worker/imgbed/tokens'
import { imgbedManageRoutes } from '../src/worker/imgbed/manage'
import { imgbedServeRoutes } from '../src/worker/imgbed/serve'
import { runImgbedMaintenance } from '../src/worker/imgbed/cleanup'
import { IMGBED_ACCESS_SAMPLE_DENOMINATOR, servedBytes, shouldSampleAccess } from '../src/worker/imgbed/access-stats'
import {
  getFile,
  getSettingsGroup,
  getStats,
  insertFile,
  listFiles,
  recordFileAccess,
  saveSettingsGroup,
  softDeleteFiles,
} from '../src/worker/imgbed/store'
import { r2ObjectKey } from '../src/worker/imgbed/storage'
import type { AppBindings, Env } from '../src/worker/env'

function database() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const db = makeD1(sqlite)
  const bucket = testR2Bucket()
  const env = testBindings(db, { FILES: bucket })
  const app = new Hono<AppBindings>()
  app.onError((error, c) => errorResponse(c, error))
  app.route('/api/imgbed', imgbedManageRoutes)
  app.route('/imgbed', imgbedServeRoutes)
  return { sqlite, db, bucket, env, app }
}

async function seed(db: D1Database, bucket: ReturnType<typeof testR2Bucket>, id: string, body = 'abcdef'): Promise<string> {
  const objectKey = r2ObjectKey(id, 'image/png', id)
  bucket.objects.set(objectKey, new TextEncoder().encode(body))
  bucket.types.set(objectKey, 'image/png')
  await insertFile(db, {
    id, objectKey, fileName: id, fileType: 'image/png', sizeBytes: body.length,
    width: null, height: null, uploadIp: null, uploadAddress: null,
    source: 'cfr2', channel: 'CloudflareR2', channelName: 'R2_env', channelId: 'env_cfr2_00000000000000000000',
    uploaderId: 'owner', createdAt: 1,
  })
  return objectKey
}

async function managerToken(db: D1Database): Promise<string> {
  return (await createToken(db, { name: 'manager', scopes: ['list', 'delete', 'manage'], expiresAt: null, autoDelete: false, createdBy: 'owner' })).token
}

function jsonHeaders(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
}

describe('imgbed trash migrations', () => {
  it('adds only migrations 490, 492 and 493 with safe defaults', () => {
    for (const [version, column] of [[490, 'deleted_at'], [492, 'view_count'], [493, 'bandwidth_bytes']] as const) {
      const migration = SCHEMA_MIGRATIONS.find((entry) => entry.version === version)
      expect(migration?.skipIfColumnExists).toEqual({ table: 'imgbed_files', column })
      expect(migration?.statements.join(' ')).toContain(`ADD COLUMN ${column}`)
    }
    expect(SCHEMA_MIGRATIONS.some((entry) => entry.version === 491)).toBe(true)

    const sqlite = new DatabaseSync(':memory:')
    sqlite.exec('CREATE TABLE imgbed_files (id TEXT PRIMARY KEY)')
    sqlite.exec("INSERT INTO imgbed_files (id) VALUES ('existing.png')")
    for (const version of [490, 492, 493]) {
      for (const statement of SCHEMA_MIGRATIONS.find((entry) => entry.version === version)!.statements) sqlite.exec(statement)
    }
    expect(sqlite.prepare('SELECT deleted_at, view_count, bandwidth_bytes FROM imgbed_files').get()).toEqual({
      deleted_at: null, view_count: 0, bandwidth_bytes: 0,
    })
  })

  it('validates trash retention as a positive bounded day count', () => {
    expect(parseOthersSettings({ trash: { retentionDays: 7 } }).trash.retentionDays).toBe(7)
    expect(() => parseOthersSettings({ trash: { retentionDays: 0 } })).toThrow(/between 1 and 3650/)
  })
})

describe('imgbed trash lifecycle', () => {
  it('soft deletes, lists, restores and permanently purges while retaining bytes until purge', async () => {
    const { db, bucket, env, app } = database()
    const objectKey = await seed(db, bucket, 'photo.png')
    const token = await managerToken(db)

    const removed = await app.request('/api/imgbed/manage/files/delete', {
      method: 'POST', headers: jsonHeaders(token), body: JSON.stringify({ ids: ['photo.png'] }),
    }, env)
    expect(removed.status).toBe(200)
    expect(await removed.json()).toEqual({ deleted: 1, failed: [] })
    expect(bucket.objects.has(objectKey)).toBe(true)
    expect((await db.prepare('SELECT deleted_at FROM imgbed_files WHERE id = ?1').bind('photo.png').first<{ deleted_at: number }>())?.deleted_at).toBeTypeOf('number')
    expect((await listFiles(db, { dir: '', recursive: true })).files).toEqual([])
    expect((await app.request('/imgbed/file/photo.png', {}, env)).status).toBe(404)

    const trash = await app.request('/api/imgbed/manage/trash', { headers: { authorization: `Bearer ${token}` } }, env)
    expect(trash.status).toBe(200)
    const trashBody = await trash.json() as { files: { id: string; deletedAt: number }[] }
    expect(trashBody.files).toHaveLength(1)
    expect(trashBody.files[0]).toMatchObject({ id: 'photo.png' })

    const restored = await app.request('/api/imgbed/manage/trash/restore', {
      method: 'POST', headers: jsonHeaders(token), body: JSON.stringify({ ids: ['photo.png'] }),
    }, env)
    expect(restored.status).toBe(200)
    expect((await app.request('/imgbed/file/photo.png', {}, env)).status).toBe(200)
    expect((await getFile(db, 'photo.png'))?.deletedAt).toBeNull()

    await softDeleteFiles(db, ['photo.png'])
    const purged = await app.request('/api/imgbed/manage/trash', {
      method: 'DELETE', headers: jsonHeaders(token), body: JSON.stringify({ ids: ['photo.png'] }),
    }, env)
    expect(purged.status).toBe(200)
    expect(await purged.json()).toEqual({ deleted: 1, failed: [] })
    expect(bucket.objects.has(objectKey)).toBe(false)
    expect(await db.prepare('SELECT id FROM imgbed_files WHERE id = ?1').bind('photo.png').first()).toBeNull()
  })

  it('keeps the trash row when the storage binding is unavailable', async () => {
    const { db, bucket, app } = database()
    const objectKey = await seed(db, bucket, 'safe.png')
    const token = await managerToken(db)
    const envWithoutFiles = testBindings(db)
    await app.request('/api/imgbed/manage/files/delete', {
      method: 'POST', headers: jsonHeaders(token), body: JSON.stringify({ ids: ['safe.png'] }),
    }, envWithoutFiles)
    const response = await app.request('/api/imgbed/manage/trash', {
      method: 'DELETE', headers: jsonHeaders(token), body: JSON.stringify({ ids: ['safe.png'] }),
    }, envWithoutFiles)
    expect(response.status).toBe(207)
    expect(bucket.objects.has(objectKey)).toBe(true)
    expect(await db.prepare('SELECT deleted_at FROM imgbed_files WHERE id = ?1').bind('safe.png').first()).not.toBeNull()
  })

  it('requires delete scope for trash operations', async () => {
    const { db, env, app } = database()
    await seed(db, testR2Bucket(), 'photo.png')
    const token = (await createToken(db, { name: 'reader', scopes: ['list'], expiresAt: null, autoDelete: false, createdBy: 'owner' })).token
    expect((await app.request('/api/imgbed/manage/trash', { headers: { authorization: `Bearer ${token}` } }, env)).status).toBe(403)
  })

  it('purges only expired trash during hourly maintenance', async () => {
    const { db, bucket, env } = database()
    const now = 2_000_000_000_000
    const oldKey = await seed(db, bucket, 'old.png')
    const recentKey = await seed(db, bucket, 'recent.png')
    await saveSettingsGroup(db, 'others', { trash: { retentionDays: 30 } })
    await softDeleteFiles(db, ['old.png'], now - 31 * 86_400_000)
    await softDeleteFiles(db, ['recent.png'], now - 86_400_000)
    expect((await getSettingsGroup(db, 'others')).trash.retentionDays).toBe(30)

    const result = await runImgbedMaintenance(env, now)
    expect(result).toEqual({ sessions: 0, tokens: 0, trash: 1 })
    expect(bucket.objects.has(oldKey)).toBe(false)
    expect(bucket.objects.has(recentKey)).toBe(true)
    expect(await db.prepare('SELECT id FROM imgbed_files WHERE id = ?1').bind('old.png').first()).toBeNull()
    expect(await db.prepare('SELECT deleted_at FROM imgbed_files WHERE id = ?1').bind('recent.png').first()).not.toBeNull()
  })

  it('leaves failed object deletions for the next maintenance pass', async () => {
    const { db, bucket } = database()
    const now = 2_000_000_000_000
    const objectKey = await seed(db, bucket, 'retry.png')
    await saveSettingsGroup(db, 'others', { trash: { retentionDays: 1 } })
    await softDeleteFiles(db, ['retry.png'], now - 2 * 86_400_000)
    const failingFiles = { delete: vi.fn(async () => { throw new Error('storage unavailable') }) } as unknown as Env['FILES']
    const env = testBindings(db, { FILES: failingFiles })
    expect(await runImgbedMaintenance(env, now)).toEqual({ sessions: 0, tokens: 0, trash: 0 })
    expect(await db.prepare('SELECT id FROM imgbed_files WHERE id = ?1').bind('retry.png').first()).not.toBeNull()
    expect(bucket.objects.has(objectKey)).toBe(true)
  })
})

describe('imgbed access statistics', () => {
  it('atomically accumulates sampled views and bytes and ranks active files', async () => {
    const { db, bucket } = database()
    await seed(db, bucket, 'popular.png', '123456')
    await seed(db, bucket, 'busy.png', 'abcdefghij')
    await seed(db, bucket, 'deleted.png', 'x')
    await recordFileAccess(db, 'popular.png', 10, 60, 1)
    await recordFileAccess(db, 'popular.png', 10, 60, 1)
    await recordFileAccess(db, 'busy.png', 10, 100, 1)
    await recordFileAccess(db, 'busy.png', 10, 100, 999)
    await softDeleteFiles(db, ['deleted.png'])
    await db.prepare("UPDATE imgbed_files SET view_count = 999, bandwidth_bytes = 9999 WHERE id = 'deleted.png'").run()

    const stats = await getStats(db)
    expect(stats).toMatchObject({ totalFiles: 2, totalViews: 30, totalBandwidthBytes: 220 })
    expect(stats.popularFiles.map((file) => file.id)).toEqual(['popular.png', 'busy.png'])
    expect(stats.topBandwidthFiles.map((file) => file.id)).toEqual(['popular.png', 'busy.png'])
    expect((await getFile(db, 'popular.png'))).toMatchObject({ viewCount: 20, bandwidthBytes: 120 })
  })

  it('records a weighted successful range response through waitUntil', async () => {
    const { db, bucket, env, app } = database()
    await seed(db, bucket, 'photo.png')
    const sampledKey = Array.from({ length: 100 }, (_, index) => `ray-${index}`).find((key) => shouldSampleAccess(key))!
    const pending: Promise<unknown>[] = []
    const context = {
      waitUntil: (promise: Promise<unknown>) => { pending.push(promise) },
      passThroughOnException: () => {},
      props: {},
      exports: {},
    } as unknown as ExecutionContext
    const response = await app.request('/imgbed/file/photo.png', { headers: { range: 'bytes=1-3', 'cf-ray': sampledKey } }, env, context)
    expect(response.status).toBe(206)
    expect(await response.text()).toBe('bcd')
    expect(pending).toHaveLength(1)
    await Promise.all(pending)
    expect(await db.prepare('SELECT view_count, bandwidth_bytes FROM imgbed_files WHERE id = ?1').bind('photo.png').first()).toEqual({
      view_count: IMGBED_ACCESS_SAMPLE_DENOMINATOR,
      bandwidth_bytes: 3 * IMGBED_ACCESS_SAMPLE_DENOMINATOR,
    })
  })

  it('does not write for unsampled, HEAD or conditional requests', async () => {
    const { db, bucket, env, app } = database()
    await seed(db, bucket, 'photo.png')
    const sampledKey = Array.from({ length: 100 }, (_, index) => `ray-${index}`).find((key) => shouldSampleAccess(key))!
    const unsampledKey = Array.from({ length: 100 }, (_, index) => `other-${index}`).find((key) => !shouldSampleAccess(key))!
    const pending: Promise<unknown>[] = []
    const context = { waitUntil: (promise: Promise<unknown>) => { pending.push(promise) }, passThroughOnException: () => {}, props: {}, exports: {} } as unknown as ExecutionContext
    await app.request('/imgbed/file/photo.png', { headers: { 'cf-ray': unsampledKey } }, env, context)
    await app.request('/imgbed/file/photo.png', { method: 'HEAD', headers: { 'cf-ray': sampledKey } }, env, context)
    const first = await app.request('/imgbed/file/photo.png', { headers: { 'cf-ray': unsampledKey } }, env, context)
    await app.request('/imgbed/file/photo.png', { headers: { 'cf-ray': sampledKey, 'if-none-match': first.headers.get('etag')! } }, env, context)
    expect(pending).toHaveLength(0)
    expect(await db.prepare('SELECT view_count, bandwidth_bytes FROM imgbed_files WHERE id = ?1').bind('photo.png').first()).toEqual({ view_count: 0, bandwidth_bytes: 0 })
  })

  it('uses returned content length rather than original size for transforms and ranges', async () => {
    const { db, bucket } = database()
    await seed(db, bucket, 'photo.png')
    const file = (await getFile(db, 'photo.png'))!
    expect(servedBytes(new Response(null, { status: 200, headers: { 'content-length': '7' } }), file)).toBe(7)
    expect(servedBytes(new Response(null, { status: 206, headers: { 'content-range': 'bytes 2-4/6' } }), file)).toBe(3)
    expect(servedBytes(new Response(null, { status: 200 }), file)).toBe(6)
  })
})
