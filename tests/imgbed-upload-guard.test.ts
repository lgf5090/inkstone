// @vitest-environment node
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'
import { blockIp, createToken } from '../src/worker/imgbed/tokens'
import { imgbedUploadRoutes } from '../src/worker/imgbed/upload-routes'
import { assertUploadAllowed, readUploadBody } from '../src/worker/imgbed/upload-guard'
import { IMGBED_SETTINGS_DEFAULTS } from '../src/shared/imgbed/settings'
import { saveSettingsGroup } from '../src/worker/imgbed/store'
import type { AppBindings } from '../src/worker/env'

function setup() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const db = makeD1(sqlite)
  const bucket = testR2Bucket()
  const env = testBindings(db, { FILES: bucket, TRUSTED_PROXY_CIDRS: '127.0.0.1' })
  const app = new Hono<AppBindings>()
  app.onError((error, c) => errorResponse(c, error))
  app.route('/api/imgbed', imgbedUploadRoutes)
  return { db, env, app, bucket }
}

async function token(db: D1Database) {
  return (await createToken(db, { name: 'upload', scopes: ['upload'], expiresAt: null, autoDelete: false, createdBy: 'owner' })).token
}

describe('imgbed upload guard', () => {
  it('blocks both single and multipart uploads for a blocked IP', async () => {
    const { db, env, app } = setup()
    await blockIp(db, '203.0.113.0/24')
    const bearer = await token(db)
    const headers = { authorization: `Bearer ${bearer}`, 'x-forwarded-for': '203.0.113.42' }
    const form = new FormData()
    form.append('file', new File([new TextEncoder().encode('hello')], 'hello.png', { type: 'image/png' }))
    const single = await app.request('/api/imgbed/upload?uploadChannel=cfr2', {
      method: 'POST', headers, body: form,
    }, env)
    expect(single.status).toBe(403)
    const init = await app.request('/api/imgbed/uploads/init', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ fileName: 'large.png', fileType: 'image/png', size: 1024, channel: 'cfr2' }),
    }, env)
    expect(init.status).toBe(403)
  })

  it('rejects active HTML content disguised as an image instead of trusting the reported MIME', async () => {
    const { db, env, app } = setup()
    const bearer = await token(db)
    const form = new FormData()
    form.append('file', new File([new TextEncoder().encode('<html><script>alert(1)</script></html>')], 'photo.png', { type: 'image/png' }))
    const response = await app.request('/api/imgbed/upload?uploadChannel=cfr2', {
      method: 'POST', headers: { authorization: `Bearer ${bearer}` }, body: form,
    }, env)
    expect(response.status).toBe(415)
    expect(await response.json()).toMatchObject({ error: { code: 'invalid_file_type' } })
    expect(await db.prepare('SELECT COUNT(*) AS n FROM imgbed_files').first<{ n: number }>()).toEqual({ n: 0 })
  })

  it('rejects a completed multipart upload whose bytes do not match the declared size', async () => {
    const { db, env, app, bucket } = setup()
    const bearer = await token(db)
    const init = await app.request('/api/imgbed/uploads/init', {
      method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({ fileName: 'chunk.txt', fileType: 'text/plain', size: 5, channel: 'cfr2' }),
    }, env)
    const upload = await init.json() as { uploadId: string }
    const part = await app.request(`/api/imgbed/uploads/${upload.uploadId}/parts/0`, {
      method: 'PUT', headers: { authorization: `Bearer ${bearer}` }, body: new TextEncoder().encode('aaaa'),
    }, env)
    expect(part.status).toBe(200)
    const complete = await app.request(`/api/imgbed/uploads/${upload.uploadId}/complete`, {
      method: 'POST', headers: { authorization: `Bearer ${bearer}` },
    }, env)
    expect(complete.status).toBe(400)
    expect(await complete.json()).toMatchObject({ error: { code: 'size_mismatch' } })
    expect(bucket.objects.size).toBe(0)
    const failed = await app.request(`/api/imgbed/uploads/${upload.uploadId}`, { headers: { authorization: `Bearer ${bearer}` } }, env)
    expect(failed.status).toBe(410)
    expect(await failed.json()).toMatchObject({ error: { code: 'upload_session_failed' } })
    const retried = await app.request(`/api/imgbed/uploads/${upload.uploadId}/complete`, {
      method: 'POST', headers: { authorization: `Bearer ${bearer}` },
    }, env)
    expect(retried.status).toBe(410)
  })

  it('replays a completed upload with channel and size fields', async () => {
    const { db, env, app } = setup()
    const bearer = await token(db)
    const headers = { authorization: `Bearer ${bearer}`, 'x-forwarded-for': '198.51.100.204' }
    const init = await app.request('/api/imgbed/uploads/init', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ fileName: 'chunk.txt', fileType: 'text/plain', size: 5, channel: 'cfr2' }),
    }, env)
    const upload = await init.json() as { uploadId: string }
    const part = await app.request(`/api/imgbed/uploads/${upload.uploadId}/parts/0`, {
      method: 'PUT', headers, body: new TextEncoder().encode('hello'),
    }, env)
    expect(part.status).toBe(200)
    const complete = await app.request(`/api/imgbed/uploads/${upload.uploadId}/complete`, { method: 'POST', headers }, env)
    expect(complete.status).toBe(200)
    const replay = await app.request(`/api/imgbed/uploads/${upload.uploadId}/complete`, { method: 'POST', headers }, env)
    expect(replay.status).toBe(200)
    const first = await complete.json() as { id: string; size: number; channel: string; channelName: string }
    expect(await replay.json()).toEqual(first)
    expect(first).toMatchObject({ size: 5, channel: 'CloudflareR2' })
    expect(first.channelName).toBeTruthy()
  })

  it('caps request bodies while streaming', async () => {
    await expect(readUploadBody(new Request('https://example.com', { method: 'POST', body: new Uint8Array([1, 2, 3, 4, 5]) }), 4))
      .rejects.toMatchObject({ status: 413 })
  })

  it('uses the trusted proxy IP instead of collapsing self-hosted users to local', async () => {
    const { db, env } = setup()
    await blockIp(db, '203.0.113.5')
    const request = new Request('https://example.com', { headers: { 'x-forwarded-for': '203.0.113.5' } })
    const guarded = testBindings(db, { ...env, TRUSTED_PROXY_CIDRS: '127.0.0.1' })
    await expect(assertUploadAllowed(guarded, request)).rejects.toMatchObject({ status: 403 })
  })

  it('does not consume the upload rate limit window for multipart part uploads', async () => {
    const { db, env, app } = setup()
    const bearer = await token(db)
    const ip = '198.51.100.201'
    const partSize = 16 * 1024 * 1024
    const totalParts = 70
    const init = await app.request('/api/imgbed/uploads/init', {
      method: 'POST',
      headers: { authorization: `Bearer ${bearer}`, 'x-forwarded-for': ip, 'content-type': 'application/json' },
      body: JSON.stringify({ fileName: 'large.txt', fileType: 'text/plain', size: partSize * totalParts, channel: 'cfr2' }),
    }, env)
    expect(init.status).toBe(200)
    const session = await init.json() as { uploadId: string; totalParts: number }
    expect(session.totalParts).toBe(totalParts)
    for (let index = 0; index < totalParts; index++) {
      const part = await app.request(`/api/imgbed/uploads/${session.uploadId}/parts/${index}`, {
        method: 'PUT', headers: { authorization: `Bearer ${bearer}`, 'x-forwarded-for': ip }, body: new TextEncoder().encode('x'),
      }, env)
      expect(part.status).toBe(200)
    }
  })

  it('counts a multi-file profile upload once and limits guest entry requests', async () => {
    const { db, env, app } = setup()
    const bearer = await token(db)
    const ip = '198.51.100.202'
    const form = new FormData()
    for (let index = 0; index < 61; index++) form.append('file', new File(['same'], `file-${index}.txt`, { type: 'text/plain' }))
    const profile = await app.request('/api/imgbed/profiles/image-auto-upload-remote/upload', {
      method: 'POST', headers: { authorization: `Bearer ${bearer}`, 'x-forwarded-for': ip }, body: form,
    }, env)
    expect(profile.status).toBe(200)
    expect((await profile.json() as { result: string[] }).result).toHaveLength(61)

    const guestRequest = new Request('https://example.com/upload', { headers: { 'x-forwarded-for': '198.51.100.203' } })
    for (let attempt = 0; attempt < 10; attempt++) await expect(assertUploadAllowed(env, guestRequest, true)).resolves.toBe('198.51.100.203')
    await expect(assertUploadAllowed(env, guestRequest, true)).rejects.toMatchObject({ status: 429 })
  })

  it('creates a thumbnail after completing a chunked image upload', async () => {
    const { db, env, app, bucket } = setup()
    const images = {
      input: () => ({
        transform: () => ({
          output: () => ({
            response: () => new Response('thumb-bytes', { status: 200, headers: { 'content-type': 'image/webp' } }),
          }),
        }),
      }),
    }
    const envWithImages = { ...env, IMAGES: images } as unknown as typeof env
    const bearer = await token(db)
    await saveSettingsGroup(db, 'upload', { ...IMGBED_SETTINGS_DEFAULTS.upload, partSizeMB: 5 })
    const headers = { authorization: `Bearer ${bearer}`, 'x-forwarded-for': '198.51.100.205' }
    const partSize = 5 * 1024 * 1024
    const total = partSize + 10
    const init = await app.request('/api/imgbed/uploads/init', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ fileName: 'large.png', fileType: 'image/png', size: total, channel: 'cfr2' }),
    }, env)
    const upload = await init.json() as { uploadId: string; partSize: number; totalParts: number }
    expect(upload).toMatchObject({ partSize, totalParts: 2 })
    const first = new Uint8Array(partSize)
    first.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
    for (let index = 0; index < 2; index++) {
      const part = await app.request(`/api/imgbed/uploads/${upload.uploadId}/parts/${index}`, {
        method: 'PUT', headers, body: index === 0 ? first : new Uint8Array(10),
      }, env)
      expect(part.status).toBe(200)
    }
    const complete = await app.request(`/api/imgbed/uploads/${upload.uploadId}/complete`, { method: 'POST', headers }, envWithImages)
    expect(complete.status).toBe(200)
    const row = await db.prepare('SELECT id, thumbnail_key FROM imgbed_files').first<{ id: string; thumbnail_key: string }>()
    expect(row?.thumbnail_key).toBe(`imgbed/thumbnails/${row?.id}.webp`)
    expect(bucket.objects.get(row!.thumbnail_key)?.byteLength).toBeGreaterThan(0)
  })
})
