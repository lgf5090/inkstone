// @vitest-environment node
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'
import { createToken } from '../src/worker/imgbed/tokens'
import { imgbedSettingsRoutes } from '../src/worker/imgbed/settings-routes'
import { imgbedUploadRoutes } from '../src/worker/imgbed/upload-routes'
import { getSettingsGroup, saveSettingsGroup } from '../src/worker/imgbed/store'
import type { AppBindings } from '../src/worker/env'

function setup() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const db = makeD1(sqlite)
  const env = testBindings(db, { FILES: testR2Bucket() })
  const app = new Hono<AppBindings>()
  app.onError((error, c) => errorResponse(c, error))
  app.route('/api/imgbed', imgbedSettingsRoutes)
  app.route('/api/imgbed', imgbedUploadRoutes)
  return { db, env, app }
}

describe('imgbed settings and upload sessions', () => {
  it('rejects invalid settings instead of silently saving the old value', async () => {
    const { db, env, app } = setup()
    const bearer = (await createToken(db, { name: 'manager', scopes: ['manage'], expiresAt: null, autoDelete: false, createdBy: 'owner' })).token
    const response = await app.request('/api/imgbed/settings/upload', {
      method: 'PUT', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({ maxFileSizeMB: 6000 }),
    }, env)
    expect(response.status).toBe(400)
  })

  it('persists a valid custom part size', async () => {
    const { db, env, app } = setup()
    const bearer = (await createToken(db, { name: 'manager', scopes: ['manage'], expiresAt: null, autoDelete: false, createdBy: 'owner' })).token
    const response = await app.request('/api/imgbed/settings/upload', {
      method: 'PUT', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({ partSizeMB: 32 }),
    }, env)
    expect(response.status).toBe(200)
    expect((await getSettingsGroup(db, 'upload')).partSizeMB).toBe(32)
  })

  it('persists and validates web upload watermark settings', async () => {
    const { db, env, app } = setup()
    const bearer = (await createToken(db, { name: 'manager', scopes: ['manage'], expiresAt: null, autoDelete: false, createdBy: 'owner' })).token
    const headers = { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }
    const response = await app.request('/api/imgbed/settings/upload', {
      method: 'PUT', headers,
      body: JSON.stringify({ watermark: { enabled: true, text: '© Inkstone', position: 'center', opacity: 0.4, size: 48 } }),
    }, env)
    expect(response.status).toBe(200)
    expect((await getSettingsGroup(db, 'upload')).watermark).toEqual({ enabled: true, text: '© Inkstone', position: 'center', opacity: 0.4, size: 48 })
    const invalid = await app.request('/api/imgbed/settings/upload', {
      method: 'PUT', headers, body: JSON.stringify({ watermark: { position: 'diagonal', opacity: 2 } }),
    }, env)
    expect(invalid.status).toBe(400)
  })

  it('deep-merges nested settings with defaults', async () => {
    const { db } = setup()
    await saveSettingsGroup(db, 'security', { access: { whiteListMode: true } })
    const security = await getSettingsGroup(db, 'security')
    expect(security.access).toMatchObject({ whiteListMode: true, allowedDomains: '', imageTransformEnabled: false })
  })

  it('rejects complete when another worker already claimed the session', async () => {
    const { db, env, app } = setup()
    const created = await createToken(db, { name: 'upload', scopes: ['upload'], expiresAt: null, autoDelete: false, createdBy: 'owner' })
    await db.prepare(`INSERT INTO imgbed_upload_sessions
      (id, actor_key, file_name, file_type, folder, name_type, channel, channel_name, channel_id, declared_size,
       total_parts, part_size, remote_upload_id, object_key, status, file_id, created_at, expires_at)
      VALUES ('session', ?1, 'a.txt', 'text/plain', '', 'default', 'cfr2', 'R2_env', 'env_cfr2_00000000000000000000', 1,
       1, 16777216, '', '', 'completing', 'a.txt', 1, ?2)`)
      .bind(`token:${created.record.id}`, Date.now() + 60_000).run()
    const response = await app.request('/api/imgbed/uploads/session/complete', {
      method: 'POST', headers: { authorization: `Bearer ${created.token}` },
    }, env)
    expect(response.status).toBe(409)
  })
})
