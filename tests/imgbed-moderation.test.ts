// @vitest-environment node
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testDurableObjectNamespace, testR2Bucket } from './doubles/bindings'
import { createToken } from '../src/worker/imgbed/tokens'
import { imgbedSettingsRoutes } from '../src/worker/imgbed/settings-routes'
import { imgbedUploadRoutes } from '../src/worker/imgbed/upload-routes'
import type { AppBindings } from '../src/worker/env'

function vault() {
  const values = new Map<string, unknown>()
  let seq = 0
  return testDurableObjectNamespace(async (request) => {
    const body = await request.json() as { value?: unknown; ciphertext?: string }
    if (request.url.endsWith('/encrypt')) {
      const ciphertext = `cipher-${++seq}`
      values.set(ciphertext, body.value)
      return Response.json({ ciphertext })
    }
    return values.has(body.ciphertext ?? '') ? Response.json({ value: values.get(body.ciphertext!) }) : new Response('', { status: 422 })
  })
}

function setup() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const db = makeD1(sqlite)
  const bucket = testR2Bucket()
  const env = testBindings(db, { FILES: bucket, CREDENTIAL_VAULT: vault() })
  const app = new Hono<AppBindings>()
  app.use('*', async (c, next) => {
    if (c.req.header('x-test-user') === 'owner') c.set('user', { id: 'owner', username: 'owner', name: 'owner', avatarUrl: '', login: 'owner', role: 'owner', createdAt: 1, settingsRaw: '' })
    await next()
  })
  app.onError((error, c) => errorResponse(c, error))
  app.route('/api/imgbed', imgbedSettingsRoutes)
  app.route('/api/imgbed', imgbedUploadRoutes)
  return { db, bucket, env, app }
}

async function token(db: D1Database, scopes: ('upload' | 'manage')[]) {
  return (await createToken(db, { name: 'moderation', scopes, expiresAt: null, autoDelete: false, createdBy: 'owner' })).token
}

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

describe('imgbed moderation', () => {
  it('decrypts the saved key and moderates after the row exists', async () => {
    const { db, env, app } = setup()
    const saved = await app.request('/api/imgbed/settings/security', {
      method: 'PUT', headers: { 'x-test-user': 'owner', 'content-type': 'application/json' },
      body: JSON.stringify({ moderate: { enabled: true, channel: 'moderatecontent.com', moderateContentApiKey: 'MODERATION_SECRET' } }),
    }, env)
    expect(saved.status).toBe(200)

    let sawRow = false
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url.startsWith('https://api.moderatecontent.com/')) {
        sawRow = Boolean(await db.prepare("SELECT id FROM imgbed_files WHERE file_name = 'photo.png'").first())
        return Response.json({ rating_label: 'everyone' })
      }
      throw new Error(`Unexpected fetch: ${url}`)
    }))
    try {
      const uploader = await token(db, ['upload'])
      const form = new FormData()
      form.append('file', new File([png], 'photo.png', { type: 'image/png' }))
      const response = await app.request('/api/imgbed/upload?uploadChannel=cfr2', {
        method: 'POST', headers: { authorization: `Bearer ${uploader}` }, body: form,
      }, env)
      expect(response.status).toBe(200)
      expect(sawRow).toBe(true)
      const row = await db.prepare("SELECT label FROM imgbed_files WHERE file_name = 'photo.png'").first<{ label: string }>()
      expect(row?.label).toBe('everyone')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('moderates chunked uploads and stores the adult label', async () => {
    const { db, env, app } = setup()
    await app.request('/api/imgbed/settings/security', {
      method: 'PUT', headers: { 'x-test-user': 'owner', 'content-type': 'application/json' },
      body: JSON.stringify({ moderate: { enabled: true, channel: 'nsfwjs', nsfwApiPath: 'https://moderate.test/check' } }),
    }, env)
    let sawRow = false
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url.startsWith('https://moderate.test/')) {
        sawRow = Boolean(await db.prepare("SELECT id FROM imgbed_files WHERE file_name = 'chunk.png'").first())
        return Response.json({ score: 0.95 })
      }
      throw new Error(`Unexpected fetch: ${url}`)
    }))
    try {
      const uploader = await token(db, ['upload'])
      const init = await app.request('/api/imgbed/uploads/init', {
        method: 'POST', headers: { authorization: `Bearer ${uploader}`, 'content-type': 'application/json' },
        body: JSON.stringify({ fileName: 'chunk.png', fileType: 'image/png', size: png.byteLength, channel: 'cfr2' }),
      }, env)
      const upload = await init.json() as { uploadId: string }
      const part = await app.request(`/api/imgbed/uploads/${upload.uploadId}/parts/0`, {
        method: 'PUT', headers: { authorization: `Bearer ${uploader}` }, body: png,
      }, env)
      expect(part.status).toBe(200)
      const complete = await app.request(`/api/imgbed/uploads/${upload.uploadId}/complete`, {
        method: 'POST', headers: { authorization: `Bearer ${uploader}` },
      }, env)
      expect(complete.status).toBe(200)
      expect(sawRow).toBe(true)
      const row = await db.prepare("SELECT label FROM imgbed_files WHERE file_name = 'chunk.png'").first<{ label: string }>()
      expect(row?.label).toBe('adult')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('rolls back the row and object when the moderation key is missing', async () => {
    const { db, bucket, env, app } = setup()
    await app.request('/api/imgbed/settings/security', {
      method: 'PUT', headers: { 'x-test-user': 'owner', 'content-type': 'application/json' },
      body: JSON.stringify({ moderate: { enabled: true, channel: 'moderatecontent.com' } }),
    }, env)
    const uploader = await token(db, ['upload'])
    const form = new FormData()
    form.append('file', new File([png], 'photo.png', { type: 'image/png' }))
    const response = await app.request('/api/imgbed/upload?uploadChannel=cfr2', {
      method: 'POST', headers: { authorization: `Bearer ${uploader}` }, body: form,
    }, env)
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ error: { code: 'moderation_unavailable' } })
    expect(await db.prepare("SELECT id FROM imgbed_files WHERE file_name = 'photo.png'").first()).toBeNull()
    expect(bucket.objects.size).toBe(0)
  })
})
