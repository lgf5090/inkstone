// @vitest-environment node
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { SCHEMA_MIGRATIONS, SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'
import { createToken } from '../src/worker/imgbed/tokens'
import { getFile, insertFile } from '../src/worker/imgbed/store'
import { resolveFileChannel } from '../src/worker/imgbed/channels'
import { imgbedSettingsRoutes } from '../src/worker/imgbed/settings-routes'
import { imgbedUploadRoutes } from '../src/worker/imgbed/upload-routes'
import type { AppBindings } from '../src/worker/env'

function setup() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const db = makeD1(sqlite)
  const bucket = testR2Bucket()
  const env = testBindings(db, { FILES: bucket })
  const app = new Hono<AppBindings>()
  app.use('*', async (c, next) => {
    if (c.req.header('x-test-user') === 'owner') c.set('user', { id: 'owner', username: 'owner', name: 'owner', avatarUrl: '', login: 'owner', role: 'owner', createdAt: 1, settingsRaw: '' })
    await next()
  })
  app.onError((error, c) => errorResponse(c, error))
  app.route('/api/imgbed', imgbedSettingsRoutes)
  app.route('/api/imgbed', imgbedUploadRoutes)
  return { sqlite, db, bucket, env, app }
}

async function token(db: D1Database, scopes: ('list' | 'upload' | 'delete' | 'manage')[]) {
  return (await createToken(db, { name: 'identity', scopes, expiresAt: null, autoDelete: false, createdBy: 'owner' })).token
}

describe('imgbed channel identity', () => {
  it('backfills stable channel ids for old files and upload sessions', () => {
    const sqlite = new DatabaseSync(':memory:')
    sqlite.exec(`
      CREATE TABLE imgbed_channels (id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL);
      CREATE TABLE imgbed_files (id TEXT PRIMARY KEY, source TEXT NOT NULL, channel_name TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE imgbed_upload_sessions (id TEXT PRIMARY KEY, channel TEXT NOT NULL, channel_name TEXT NOT NULL);
      INSERT INTO imgbed_channels VALUES ('custom', 's3', 'Old name');
      INSERT INTO imgbed_files (id, source, channel_name) VALUES ('a.png', 's3', 'Old name');
      INSERT INTO imgbed_files (id, source, channel_name) VALUES ('b.png', 'cfr2', 'R2_env');
      INSERT INTO imgbed_upload_sessions VALUES ('session', 's3', 'Old name');
    `)
    for (const version of [484, 485]) {
      const migration = SCHEMA_MIGRATIONS.find((entry) => entry.version === version)
      expect(migration).toBeDefined()
      for (const statement of migration!.statements) sqlite.exec(statement)
    }
    expect(sqlite.prepare("SELECT channel_id FROM imgbed_files WHERE id = 'a.png'").get()).toEqual({ channel_id: 'custom' })
    expect(sqlite.prepare("SELECT channel_id FROM imgbed_files WHERE id = 'b.png'").get()).toEqual({ channel_id: 'env_cfr2_00000000000000000000' })
    expect(sqlite.prepare("SELECT channel_id FROM imgbed_upload_sessions WHERE id = 'session'").get()).toEqual({ channel_id: 'custom' })
  })

  it('keeps resolving a file after its channel is renamed', async () => {
    const { db, env } = setup()
    await db.prepare(`INSERT INTO imgbed_channels
      (id,type,name,config,credentials_ciphertext,credentials_hint,enabled,fixed,quota_enabled,quota_limit_gb,quota_threshold,position,created_at,updated_at)
      VALUES ('custom','s3','Old name','{}','','{}',1,0,0,NULL,95,0,1,1)`).run()
    await insertFile(db, {
      id: 'a.png', objectKey: 'a.png', fileName: 'a.png', fileType: 'image/png', sizeBytes: 1,
      width: null, height: null, uploadIp: null, uploadAddress: null,
      source: 's3', channel: 'S3', channelName: 'Old name', channelId: 'custom', uploaderId: null, createdAt: 1,
    })
    await db.prepare("UPDATE imgbed_channels SET name = 'New name' WHERE id = 'custom'").run()
    const file = await getFile(db, 'a.png')
    expect(file).not.toBeNull()
    const resolved = await resolveFileChannel(env, db, file!)
    expect(resolved?.name).toBe('New name')
  })

  it('refuses to delete a channel still referenced by a file', async () => {
    const { db, env, app } = setup()
    await db.prepare(`INSERT INTO imgbed_channels
      (id,type,name,config,credentials_ciphertext,credentials_hint,enabled,fixed,quota_enabled,quota_limit_gb,quota_threshold,position,created_at,updated_at)
      VALUES ('custom','s3','S3','{}','','{}',1,0,0,NULL,95,0,1,1)`).run()
    await insertFile(db, {
      id: 'a.png', objectKey: 'a.png', fileName: 'a.png', fileType: 'image/png', sizeBytes: 1,
      width: null, height: null, uploadIp: null, uploadAddress: null,
      source: 's3', channel: 'S3', channelName: 'S3', channelId: 'custom', uploaderId: null, createdAt: 1,
    })
    const response = await app.request('/api/imgbed/channels/custom', { method: 'DELETE', headers: { 'x-test-user': 'owner' } }, env)
    expect(response.status).toBe(409)
    expect(await db.prepare("SELECT id FROM imgbed_channels WHERE id = 'custom'").first()).toBeTruthy()
  })

  it('stores the stable channel id on a new upload', async () => {
    const { db, env, app } = setup()
    const bearer = await token(db, ['upload'])
    const form = new FormData()
    form.append('file', new File([new TextEncoder().encode('hello')], 'hello.txt', { type: 'text/plain' }))
    const response = await app.request('/api/imgbed/upload?uploadChannel=cfr2', {
      method: 'POST', headers: { authorization: `Bearer ${bearer}` }, body: form,
    }, env)
    expect(response.status).toBe(200)
    const row = await db.prepare("SELECT channel_id FROM imgbed_files WHERE file_name = 'hello.txt'").first<{ channel_id: string }>()
    expect(row?.channel_id).toBe('env_cfr2_00000000000000000000')
  })
})
