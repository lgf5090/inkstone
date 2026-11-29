// @vitest-environment node
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import type { AppBindings } from '../src/worker/env'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { sha256Hex } from '../src/worker/lib/encoding'
import { imgbedAlbumRoutes } from '../src/worker/imgbed/album-routes'
import { imgbedPublicRoutes } from '../src/worker/imgbed/public-routes'
import { imgbedUploadRoutes } from '../src/worker/imgbed/upload-routes'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'

function setup() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const db = makeD1(sqlite)
  const env = testBindings(db, { FILES: testR2Bucket(), TRUSTED_PROXY_CIDRS: '127.0.0.1' })
  const app = new Hono<AppBindings>()
  app.use('*', async (c, next) => {
    if (c.req.header('x-test-user') === 'owner') c.set('user', { id: 'owner', username: 'owner', name: 'owner', avatarUrl: '', login: 'owner', role: 'owner', createdAt: 1, settingsRaw: '' })
    await next()
  })
  app.onError((error, c) => errorResponse(c, error))
  app.route('/api/imgbed', imgbedUploadRoutes)
  app.route('/api/imgbed', imgbedAlbumRoutes)
  app.route('/api/imgbed', imgbedPublicRoutes)
  return { db, env, app, headers: { 'x-test-user': 'owner', 'content-type': 'application/json' } }
}

function json(body: unknown): RequestInit {
  return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
}

function upload(content = 'guest claim upload'): FormData {
  const form = new FormData()
  form.append('file', new File([content], 'claim.txt', { type: 'text/plain' }))
  return form
}

async function createClaim(app: Hono<AppBindings>, env: AppBindings['Bindings'], headers: Record<string, string>): Promise<{ token: string; albumId: string; prefix: string }> {
  const createdAlbum = await app.request('/api/imgbed/manage/albums', { ...json({ name: 'Claims' }), headers }, env)
  const { album } = await createdAlbum.json() as { album: { id: string } }
  const response = await app.request(`/api/imgbed/manage/albums/${album.id}/guest-claims`, {
    ...json({ folder: 'claims/inbox', quotaMB: 1, expiresAt: Date.now() + 60_000 }), headers,
  }, env)
  expect(response.status).toBe(201)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  const body = await response.json() as { token: string; url: string; claim: { tokenPrefix: string } }
  expect(body.token).toMatch(/^imggc_[A-Za-z0-9_-]{43}$/)
  expect(body.url).toBe(`/imgbed/guest?claim=${body.token}`)
  return { token: body.token, albumId: album.id, prefix: body.claim.tokenPrefix }
}

describe('imgbed guest claim credentials', () => {
  it('stores only a hash, redeems an HttpOnly session and never lists the credential again', async () => {
    const { db, env, app, headers } = setup()
    const claim = await createClaim(app, env, headers)
    const stored = await db.prepare('SELECT token_hash, token_prefix FROM imgbed_guest_claims WHERE token_prefix = ?1').bind(claim.prefix).first<{ token_hash: string; token_prefix: string }>()
    expect(stored?.token_hash).toBe(await sha256Hex(claim.token))
    expect(stored?.token_hash).not.toBe(claim.token)

    const redeemed = await app.request('/api/imgbed/public/guest-claims/redeem', { ...json({ code: claim.token }), headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.0.2.44' } }, env)
    expect(redeemed.status).toBe(200)
    expect(redeemed.headers.get('cache-control')).toBe('private, no-store')
    const cookie = redeemed.headers.get('set-cookie') ?? ''
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('SameSite=Strict')
    expect(cookie).not.toContain(claim.token)
    expect(await redeemed.json()).toMatchObject({ folder: 'claims/inbox/', quotaBytes: 1024 * 1024 })
    const config = await app.request('/api/imgbed/public/upload-config', { headers: { cookie } }, env)
    expect(await config.json()).toMatchObject({ enabled: true, folder: 'claims/inbox/', guestClaim: { folder: 'claims/inbox/' } })

    const listed = await app.request(`/api/imgbed/manage/albums/${claim.albumId}/guest-claims`, { headers }, env)
    const text = await listed.text()
    expect(text).not.toContain(claim.token)
    expect(text).not.toContain(stored!.token_hash)
    expect(JSON.parse(text)).toMatchObject({ claims: [{ tokenPrefix: claim.prefix, status: 'active', usedBytes: 0 }] })
  })

  it('forces the claim folder, enforces quota and invalidates upload access on revocation', async () => {
    const { db, env, app, headers } = setup()
    const claim = await createClaim(app, env, headers)
    const redeemed = await app.request('/api/imgbed/public/guest-claims/redeem', { ...json({ code: claim.token }), headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.0.2.45' } }, env)
    const cookie = (redeemed.headers.get('set-cookie') ?? '').split(';', 1)[0]!
    const first = await app.request('/api/imgbed/upload?uploadFolder=other&uploadChannel=external', {
      method: 'POST', headers: { cookie, 'x-forwarded-for': '192.0.2.45' }, body: upload(),
    }, env)
    expect(first.status).toBe(200)
    const result = await first.json() as [{ id: string }]
    expect(result[0]!.id.startsWith('claims/inbox/')).toBe(true)
    expect(await db.prepare('SELECT uploader_id, directory FROM imgbed_files WHERE id = ?1').bind(result[0]!.id).first())
      .toEqual({ uploader_id: `guest-claim:${await sha256Hex(claim.token)}`, directory: 'claims/inbox/' })

    await db.prepare('UPDATE imgbed_guest_claims SET quota_bytes = 1 WHERE token_prefix = ?1').bind(claim.prefix).run()
    const overQuota = await app.request('/api/imgbed/upload', { method: 'POST', headers: { cookie, 'x-forwarded-for': '192.0.2.45' }, body: upload() }, env)
    expect(overQuota.status).toBe(413)
    expect((await overQuota.json() as { error: { code: string } }).error.code).toBe('quota_exceeded')

    const revoked = await app.request(`/api/imgbed/manage/albums/${claim.albumId}/guest-claims/${encodeURIComponent(claim.prefix)}`, { method: 'DELETE', headers }, env)
    expect(revoked.status).toBe(200)
    const denied = await app.request('/api/imgbed/upload', { method: 'POST', headers: { cookie, 'x-forwarded-for': '192.0.2.45' }, body: upload() }, env)
    expect(denied.status).toBe(401)
    const listed = await app.request(`/api/imgbed/manage/albums/${claim.albumId}/guest-claims`, { headers }, env)
    expect(await listed.json()).toMatchObject({ claims: [{ status: 'revoked', usedBytes: expect.any(Number), uploadedFiles: 1 }] })
  })

  it('rejects expired and malformed claims without falling back to anonymous upload', async () => {
    const { db, env, app, headers } = setup()
    const claim = await createClaim(app, env, headers)
    const redeemed = await app.request('/api/imgbed/public/guest-claims/redeem', { ...json({ code: claim.token }), headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.0.2.46' } }, env)
    const cookie = (redeemed.headers.get('set-cookie') ?? '').split(';', 1)[0]!
    await db.prepare('UPDATE imgbed_guest_claims SET expires_at = 1 WHERE token_prefix = ?1').bind(claim.prefix).run()
    const expired = await app.request('/api/imgbed/upload', { method: 'POST', headers: { cookie, 'x-forwarded-for': '192.0.2.46' }, body: upload() }, env)
    expect(expired.status).toBe(401)
    const malformed = await app.request('/api/imgbed/public/guest-claims/redeem', { ...json({ code: 'imggc_invalid' }), headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.0.2.47' } }, env)
    expect(malformed.status).toBe(404)
  })
})
