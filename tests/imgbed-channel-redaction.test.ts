// @vitest-environment node
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'
import { createToken } from '../src/worker/imgbed/tokens'
import { insertFile } from '../src/worker/imgbed/store'
import { imgbedManageRoutes } from '../src/worker/imgbed/manage'
import { imgbedSettingsRoutes } from '../src/worker/imgbed/settings-routes'
import type { AppBindings } from '../src/worker/env'

function setup() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const db = makeD1(sqlite)
  const app = new Hono<AppBindings>()
  app.use('*', async (c, next) => {
    if (c.req.header('x-test-user') === 'owner') c.set('user', { id: 'owner', username: 'owner', name: 'owner', avatarUrl: '', login: 'owner', role: 'owner', createdAt: 1, settingsRaw: '' })
    await next()
  })
  app.onError((error, c) => errorResponse(c, error))
  app.route('/api/imgbed', imgbedManageRoutes)
  app.route('/api/imgbed', imgbedSettingsRoutes)
  return { db, app }
}

async function token(db: D1Database, scopes: ('list' | 'upload' | 'delete' | 'manage')[]) {
  return (await createToken(db, { name: 'redaction', scopes, expiresAt: null, autoDelete: false, createdBy: 'owner' })).token
}

describe('imgbed channel and file redaction', () => {
  it('never returns resolved channel credentials from quota', async () => {
    const { db, app } = setup()
    const env = testBindings(db, {
      S3_ACCESS_KEY_ID: 'AKIA_REDACTION',
      S3_SECRET_ACCESS_KEY: 'SECRET_REDACTION',
      S3_BUCKET_NAME: 'bucket',
    })
    const response = await app.request('/api/imgbed/manage/quota', { headers: { 'x-test-user': 'owner' } }, env)
    const text = await response.text()
    expect(response.status).toBe(200)
    expect(text).not.toContain('SECRET_REDACTION')
    expect(text).not.toContain('credentials')
  })

  it('does not expose channel config to a list-only token', async () => {
    const { db, app } = setup()
    await db.prepare(`INSERT INTO imgbed_channels
      (id,type,name,config,credentials_ciphertext,credentials_hint,enabled,fixed,quota_enabled,quota_limit_gb,quota_threshold,position,created_at,updated_at)
      VALUES ('dav','webdav','DAV',?1,'','{}',1,0,0,NULL,95,0,1,1)`)
      .bind(JSON.stringify({ baseUrl: 'https://dav.example.com', headers: { Authorization: 'Bearer HEADER_SECRET' } })).run()
    const bearer = await token(db, ['list'])
    const response = await app.request('/api/imgbed/channels', { headers: { authorization: `Bearer ${bearer}` } }, testBindings(db))
    const body = await response.json() as { channels: Record<string, unknown>[] }
    expect(body.channels[0]).toEqual({ id: 'dav', type: 'webdav', name: 'DAV', fixed: false })
    expect(JSON.stringify(body)).not.toContain('HEADER_SECRET')
  })

  it('redacts external links from list-only file responses', async () => {
    const { db, app } = setup()
    await insertFile(db, {
      id: 'external.png', objectKey: '', fileName: 'external.png', fileType: 'image/png', sizeBytes: 0,
      width: null, height: null, uploadIp: null, uploadAddress: null, source: 'external',
      externalLink: 'https://example.com/private.png', channel: 'External', channelName: 'External', channelId: 'external', uploaderId: null, createdAt: 1,
    })
    const bearer = await token(db, ['list'])
    const response = await app.request('/api/imgbed/manage/list', { headers: { authorization: `Bearer ${bearer}` } }, testBindings(db))
    const body = await response.json() as { files: { externalLink?: string | null }[] }
    expect(body.files[0]?.externalLink).toBeUndefined()
  })
})
