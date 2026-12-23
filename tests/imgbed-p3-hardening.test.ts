// @vitest-environment node
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testDurableObjectNamespace, testR2Bucket } from './doubles/bindings'
import { createToken, updateToken } from '../src/worker/imgbed/tokens'
import { insertFile, saveSettingsGroup } from '../src/worker/imgbed/store'
import { GUEST_CLAIM_COOKIE } from '../src/worker/imgbed/guest-claims'
import { imgbedSettingsRoutes } from '../src/worker/imgbed/settings-routes'
import { imgbedUploadRoutes } from '../src/worker/imgbed/upload-routes'
import { imgbedManageRoutes } from '../src/worker/imgbed/manage'
import { imgbedPublicRoutes } from '../src/worker/imgbed/public-routes'
import { imgbedServeRoutes } from '../src/worker/imgbed/serve'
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
  const env = testBindings(db, { FILES: bucket, CREDENTIAL_VAULT: vault(), TRUSTED_PROXY_CIDRS: '127.0.0.1' })
  const app = new Hono<AppBindings>()
  app.use('*', async (c, next) => {
    if (c.req.header('x-test-user') === 'owner') c.set('user', { id: 'owner', username: 'owner', name: 'owner', avatarUrl: '', login: 'owner', role: 'owner', createdAt: 1, settingsRaw: '' })
    await next()
  })
  app.onError((error, c) => errorResponse(c, error))
  app.route('/imgbed', imgbedServeRoutes)
  app.route('/api/imgbed', imgbedSettingsRoutes)
  app.route('/api/imgbed', imgbedUploadRoutes)
  app.route('/api/imgbed', imgbedManageRoutes)
  app.route('/api/imgbed', imgbedPublicRoutes)
  return { db, env, app }
}

function headers(extra: Record<string, string> = {}): Record<string, string> {
  return { 'x-test-user': 'owner', 'content-type': 'application/json', ...extra }
}

async function uploadToken(db: D1Database): Promise<string> {
  return (await createToken(db, { name: 'upload', scopes: ['upload'], expiresAt: null, autoDelete: false, createdBy: 'owner' })).token
}

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

afterEach(() => { vi.unstubAllGlobals() })

describe('imgbed P3 hardening', () => {
  it('serves a short-lived moderation preview URL under whitelist mode', async () => {
    const { db, env, app } = setup()
    const saved = await app.request('/api/imgbed/settings/security', {
      method: 'PUT', headers: headers(),
      body: JSON.stringify({ moderate: { enabled: true, channel: 'moderatecontent.com', moderateContentApiKey: 'KEY' }, access: { whiteListMode: true } }),
    }, env)
    expect(saved.status).toBe(200)
    let previewUrl = ''
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input)
      if (!url.startsWith('https://api.moderatecontent.com/')) throw new Error(`Unexpected fetch: ${url}`)
      previewUrl = new URLSearchParams(String(init?.body ?? '')).get('url') ?? ''
      return Response.json({ rating_label: 'everyone' })
    }))
    const form = new FormData()
    form.append('file', new File([png], 'photo.png', { type: 'image/png' }))
    const uploaded = await app.request('/api/imgbed/upload?uploadChannel=cfr2', {
      method: 'POST', headers: { authorization: `Bearer ${await uploadToken(db)}` }, body: form,
    }, env)
    expect(uploaded.status).toBe(200)
    expect(previewUrl).toContain('moderation=')
    const preview = new URL(previewUrl)
    const served = await app.request(`${preview.pathname}${preview.search}`, {}, env)
    expect(served.status).toBe(200)
    expect(served.headers.get('cache-control')).toContain('no-store')
    const tampered = new URL(previewUrl)
    tampered.searchParams.set('moderation', '1.invalid')
    expect((await app.request(`${tampered.pathname}${tampered.search}`, {}, env)).status).toBe(403)
  })

  it('does not deduplicate across guest visitors and clears stale claim cookies', async () => {
    const { db, env, app } = setup()
    await saveSettingsGroup(db, 'upload', { guestUpload: { enabled: true, folder: 'guest/inbox' } })
    const upload = async (cookie = ''): Promise<Response> => {
      const form = new FormData()
      form.append('file', new File([png], 'same.png', { type: 'image/png' }))
      return app.request('/api/imgbed/upload', {
        method: 'POST', headers: { 'x-forwarded-for': '203.0.113.7', ...(cookie ? { cookie } : {}) }, body: form,
      }, env)
    }
    const first = await (await upload()).json() as [{ id: string }]
    const second = await (await upload()).json() as [{ id: string }]
    expect(first[0]?.id).not.toBe(second[0]?.id)
    const stale = await upload(`${GUEST_CLAIM_COOKIE}=not-a-valid-token`)
    expect(stale.status).toBe(200)
    expect(stale.headers.get('set-cookie') ?? '').toContain(GUEST_CLAIM_COOKIE)
  })

  it('allows guest resume by signed session token across IPs', async () => {
    const { db, env, app } = setup()
    await saveSettingsGroup(db, 'upload', { guestUpload: { enabled: true, folder: 'guest/inbox' } })
    const init = await app.request('/api/imgbed/uploads/init', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.1' },
      body: JSON.stringify({ fileName: 'chunk.png', fileType: 'image/png', size: png.byteLength, channel: 'cfr2' }),
    }, env)
    expect(init.status).toBe(200)
    const session = await init.json() as { uploadId: string; resumeToken?: string }
    expect(session.resumeToken).toBeTruthy()
    const denied = await app.request(`/api/imgbed/uploads/${session.uploadId}`, { headers: { 'x-forwarded-for': '203.0.113.2' } }, env)
    expect(denied.status).toBe(403)
    const resumed = await app.request(`/api/imgbed/uploads/${session.uploadId}?resumeToken=${encodeURIComponent(session.resumeToken!)}`, { headers: { 'x-forwarded-for': '203.0.113.3' } }, env)
    expect(resumed.status).toBe(200)
  })

  it('rejects empty scopes and past expiry when creating or updating tokens', async () => {
    const { db, env, app } = setup()
    expect((await app.request('/api/imgbed/tokens', { method: 'POST', headers: headers(), body: JSON.stringify({ name: 'empty', scopes: [] }) }, env)).status).toBe(400)
    expect((await app.request('/api/imgbed/tokens', { method: 'POST', headers: headers(), body: JSON.stringify({ name: 'past', scopes: ['list'], expiresAt: Date.now() - 1000 }) }, env)).status).toBe(400)
    const created = await createToken(db, { name: 'ok', scopes: ['list'], expiresAt: Date.now() + 60_000, autoDelete: false, createdBy: 'owner' })
    const emptyPatch = await app.request(`/api/imgbed/tokens/${created.record.id}`, { method: 'PUT', headers: headers(), body: JSON.stringify({ scopes: [] }) }, env)
    expect(emptyPatch.status).toBe(400)
    const pastPatch = await app.request(`/api/imgbed/tokens/${created.record.id}`, { method: 'PUT', headers: headers(), body: JSON.stringify({ expiresAt: Date.now() - 1000 }) }, env)
    expect(pastPatch.status).toBe(400)
    await expect(updateToken(db, created.record.id, { scopes: [] })).rejects.toThrow()
  })

  it('validates restored file fields without aborting the whole batch', async () => {
    const { env, app } = setup()
    const response = await app.request('/api/imgbed/manage/restore', {
      method: 'POST', headers: headers(),
      body: JSON.stringify({
        format: 'inkstone-imgbed-backup', version: 1,
        files: [
          { id: 'bad-type.bin', fileName: 'bad-type.bin', fileType: 'application/x-msdownload', sizeBytes: 1 },
          { id: 'bad-link.png', fileName: 'bad-link.png', fileType: 'image/png', sizeBytes: 1, externalLink: 'javascript:alert(1)' },
          { id: 'bad-channel.png', fileName: 'bad-channel.png', fileType: 'image/png', sizeBytes: 1, channel: 'FTP' },
          { id: 'good.png', fileName: 'good.png', fileType: 'image/png', sizeBytes: 1, channel: 'CloudflareR2' },
        ],
      }),
    }, env)
    expect(response.status).toBe(207)
    const body = await response.json() as { restoredFiles: number; fileErrors: { id: string }[] }
    expect(body.restoredFiles).toBe(1)
    expect(body.fileErrors.map((entry) => entry.id)).toEqual(['bad-type.bin', 'bad-link.png', 'bad-channel.png'])
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it('returns global top tags for the public gallery beyond the first page', async () => {
    const { db, env, app } = setup()
    await saveSettingsGroup(db, 'others', { publicBrowse: { enabled: true, allowedDir: '*', showTags: true } })
    for (let index = 0; index < 3; index++) {
      await insertFile(db, {
        id: `public/${index}.png`, objectKey: `imgbed/images/${index}.png`, fileName: `${index}.png`, fileType: 'image/png',
        sizeBytes: 8, width: 1, height: 1, uploadIp: '203.0.113.7', uploadAddress: null, source: 'cfr2',
        channel: 'CloudflareR2', channelName: 'R2', channelId: 'env_cfr2_00000000000000000000',
        uploaderId: 'owner', createdAt: 1000 - index,
      })
    }
    await db.prepare("INSERT INTO imgbed_file_tags (file_id, tag, created_at) VALUES ('public/0.png','common',1),('public/1.png','common',1),('public/2.png','rare',1)").run()
    const response = await app.request('/api/imgbed/public/list?dir=public&count=1', {}, env)
    expect(response.status).toBe(200)
    const body = await response.json() as { files: unknown[]; tags: { tag: string; count: number }[] }
    expect(body.files).toHaveLength(1)
    expect(body.tags.slice(0, 2)).toEqual([{ tag: 'common', count: 2 }, { tag: 'rare', count: 1 }])
  })
})
