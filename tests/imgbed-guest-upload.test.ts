// @vitest-environment node
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { imgbedUploadRoutes } from '../src/worker/imgbed/upload-routes'
import { imgbedManageRoutes } from '../src/worker/imgbed/manage'
import { imgbedPublicRoutes } from '../src/worker/imgbed/public-routes'
import { saveSettingsGroup } from '../src/worker/imgbed/store'
import { assertUploadAllowed } from '../src/worker/imgbed/upload-guard'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'
import type { AppBindings } from '../src/worker/env'

function setup() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const db = makeD1(sqlite)
  const env = testBindings(db, { FILES: testR2Bucket(), TRUSTED_PROXY_CIDRS: '127.0.0.1' })
  const app = new Hono<AppBindings>()
  app.onError((error, c) => errorResponse(c, error))
  app.route('/api/imgbed', imgbedUploadRoutes)
  app.route('/api/imgbed', imgbedManageRoutes)
  app.route('/api/imgbed', imgbedPublicRoutes)
  return { db, env, app }
}

function form(content = 'guest upload'): FormData {
  const value = new FormData()
  value.append('file', new File([content], 'guest.txt', { type: 'text/plain' }))
  return value
}

describe('imgbed optional guest upload', () => {
  it('is disabled by default and exposes only a safe public config', async () => {
    const { env, app } = setup()
    expect((await app.request('/api/imgbed/upload', { method: 'POST', body: form() }, env)).status).toBe(401)
    const config = await app.request('/api/imgbed/public/upload-config', {}, env)
    expect(config.status).toBe(200)
    const body = await config.json() as Record<string, unknown>
    expect(body).toMatchObject({ enabled: false, claimInvalid: false })
    expect(body).not.toHaveProperty('folder')
    expect(body).not.toHaveProperty('allowedFileTypes')
    expect(body).not.toHaveProperty('watermark')
    expect(config.headers.get('cache-control')).toBe('private, no-store')
  })

  it('uploads anonymously into the fixed folder without granting management access', async () => {
    const { db, env, app } = setup()
    await saveSettingsGroup(db, 'upload', { guestUpload: { enabled: true, folder: 'guest/inbox' } })
    const response = await app.request('/api/imgbed/upload?uploadFolder=other&uploadChannel=external', {
      method: 'POST', headers: { 'x-forwarded-for': '203.0.113.10' }, body: form(),
    }, env)
    expect(response.status).toBe(200)
    const result = await response.json() as [{ id: string }]
    expect(result[0]?.id.startsWith('guest/inbox/')).toBe(true)
    expect(await db.prepare('SELECT uploader_id, source, directory FROM imgbed_files WHERE id = ?1').bind(result[0]!.id).first())
      .toEqual({ uploader_id: 'guest', source: 'cfr2', directory: 'guest/inbox/' })
    expect((await app.request('/api/imgbed/manage/list', {}, env)).status).toBe(401)
  })

  it('does not fall back to guest access when credentials are supplied but invalid', async () => {
    const { db, env, app } = setup()
    await saveSettingsGroup(db, 'upload', { guestUpload: { enabled: true, folder: 'guest' } })
    const response = await app.request('/api/imgbed/upload', {
      method: 'POST', headers: { authorization: 'Bearer img_invalid' }, body: form(),
    }, env)
    expect(response.status).toBe(401)
  })

  it('uses a stricter guest rate limit', async () => {
    const { env } = setup()
    const request = new Request('https://example.com/api/imgbed/upload', { headers: { 'x-forwarded-for': '198.51.100.77' } })
    for (let attempt = 0; attempt < 10; attempt += 1) await expect(assertUploadAllowed(env, request, true)).resolves.toBe('198.51.100.77')
    await expect(assertUploadAllowed(env, request, true)).rejects.toMatchObject({ status: 429 })
  })
})
