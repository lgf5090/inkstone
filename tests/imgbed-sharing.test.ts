// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'
import { SCHEMA_MIGRATIONS, SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { sha256Hex } from '../src/worker/lib/encoding'
import { deleteFileRow, insertFile, renameFileRow } from '../src/worker/imgbed/store'
import { createToken } from '../src/worker/imgbed/tokens'
import { imgbedShareRoutes } from '../src/worker/imgbed/share-routes'
import { imgbedAlbumRoutes } from '../src/worker/imgbed/album-routes'
import { imgbedPublicRoutes } from '../src/worker/imgbed/public-routes'
import { imgbedServeRoutes } from '../src/worker/imgbed/serve'
import type { AppBindings } from '../src/worker/env'

function database() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  return { sqlite, db: makeD1(sqlite) }
}

function appFor(routes: Hono<AppBindings>[], prefix: string): Hono<AppBindings> {
  const app = new Hono<AppBindings>()
  app.use('*', async (c, next) => {
    if (c.req.header('x-test-user') === 'owner') c.set('user', { id: 'owner', username: 'owner', name: 'owner', avatarUrl: '', login: 'owner', role: 'owner', createdAt: 1, settingsRaw: '' })
    await next()
  })
  app.onError((error, c) => errorResponse(c, error))
  for (const route of routes) app.route(prefix, route)
  return app
}

async function environment() {
  const { sqlite, db } = database()
  const bucket = testR2Bucket()
  const env = testBindings(db, { FILES: bucket })
  const token = await createToken(db, { name: 'share manager', scopes: ['manage'], expiresAt: null, autoDelete: false, createdBy: 'owner' })
  const app = appFor([imgbedShareRoutes, imgbedAlbumRoutes, imgbedPublicRoutes], '/api/imgbed')
  app.route('/imgbed', imgbedServeRoutes)
  return { sqlite, db, bucket, env, app, authorization: `Bearer ${token.token}`, ownerHeaders: { 'x-test-user': 'owner' } }
}

async function seedFile(db: D1Database, bucket: ReturnType<typeof testR2Bucket>, id: string, body = id): Promise<void> {
  const key = `imgbed/images/${id}`
  const bytes = new TextEncoder().encode(body)
  bucket.objects.set(key, bytes)
  bucket.types.set(key, 'image/png')
  await insertFile(db, {
    id, objectKey: key, fileName: id, fileType: 'image/png', sizeBytes: bytes.byteLength,
    width: null, height: null, uploadIp: null, uploadAddress: null,
    source: 'cfr2', channel: 'CloudflareR2', channelName: 'R2_env', channelId: 'env_cfr2_00000000000000000000',
    uploaderId: 'owner', createdAt: 1,
  })
}

function json(body: unknown): RequestInit {
  return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
}

function cookieFrom(response: Response): { name: string; value: string } {
  const header = response.headers.get('set-cookie')
  expect(header).toBeTruthy()
  const first = header!.split(';', 1)[0]!
  const index = first.indexOf('=')
  return { name: first.slice(0, index), value: first.slice(index + 1) }
}

describe('imgbed sharing migrations', () => {
  it('spends 494, 495 and 496 on the share and album tables', () => {
    expect(SCHEMA_MIGRATIONS.find((entry) => entry.version === 494)?.statements.join(' ')).toContain('CREATE TABLE IF NOT EXISTS imgbed_share_tokens')
    expect(SCHEMA_MIGRATIONS.find((entry) => entry.version === 495)?.statements.join(' ')).toContain('CREATE TABLE IF NOT EXISTS imgbed_albums')
    expect(SCHEMA_MIGRATIONS.find((entry) => entry.version === 496)?.statements.join(' ')).toContain('CREATE TABLE IF NOT EXISTS imgbed_album_files')
    const sqlite = new DatabaseSync(':memory:')
    for (const migration of SCHEMA_MIGRATIONS.filter((entry) => entry.version >= 494 && entry.version <= 496)) {
      for (const statement of migration.statements) sqlite.exec(statement)
    }
    const columns = (table: string) => sqlite.prepare(`PRAGMA table_info(${table})`).all().map((row) => (row as { name: string }).name)
    expect(columns('imgbed_share_tokens')).toEqual(['id', 'token_hash', 'file_id', 'password_hash', 'expires_at', 'revoked_at', 'created_at'])
    expect(columns('imgbed_albums')).toContain('share_token_hash')
    expect(columns('imgbed_albums')).not.toContain('cover_file_id')
    expect(columns('imgbed_album_files')).toEqual(['album_id', 'file_id', 'created_at'])
  })
})

describe('imgbed file shares', () => {
  it('creates hashed capability links and rejects expired, revoked, mismatched and malformed tokens', async () => {
    const { db, bucket, env, app, authorization } = await environment()
    await seedFile(db, bucket, 'photo.png', 'photo-bytes')
    await seedFile(db, bucket, 'other.png', 'other-bytes')
    const anonymous = await app.request('/api/imgbed/manage/shares', json({ fileId: 'photo.png' }), env)
    expect(anonymous.status).toBe(401)

    const created = await app.request('/api/imgbed/manage/shares', {
      ...json({ fileId: 'photo.png', expiresAt: Date.now() + 60_000 }),
      headers: { 'content-type': 'application/json', authorization },
    }, env)
    expect(created.status).toBe(201)
    const body = await created.json() as { token: string; url: string; share: { id: string } }
    expect(body.token).toMatch(/^imgsh_[A-Za-z0-9_-]{43}$/)
    expect(body.url).toBe(`/imgbed/share/${body.token}`)
    const stored = await db.prepare('SELECT token_hash, file_id FROM imgbed_share_tokens WHERE id = ?1').bind(body.share.id).first<{ token_hash: string; file_id: string }>()
    expect(stored?.token_hash).toBe(await sha256Hex(body.token))
    expect(stored?.token_hash).not.toBe(body.token)
    expect(stored?.file_id).toBe('photo.png')

    const metadata = await app.request(`/api/imgbed/public/share?token=${body.token}`, {}, env)
    expect(metadata.status).toBe(200)
    expect((await metadata.json() as { file: { name: string } }).file.name).toBe('photo.png')
    const served = await app.request(`/imgbed/file/photo.png?share=${body.token}`, {}, env)
    expect(served.status).toBe(200)
    expect(await served.text()).toBe('photo-bytes')
    expect(served.headers.get('cache-control')).toBe('private, no-store')
    expect(served.headers.get('vary')).toContain('Cookie')
    expect((await app.request(`/imgbed/file/other.png?share=${body.token}`, {}, env)).status).toBe(404)
    expect((await app.request('/imgbed/file/photo.png?share=invalid', {}, env)).status).toBe(404)

    const revoked = await app.request(`/api/imgbed/manage/shares/${body.share.id}`, { method: 'DELETE', headers: { authorization } }, env)
    expect(revoked.status).toBe(200)
    expect((await app.request(`/api/imgbed/public/share?token=${body.token}`, {}, env)).status).toBe(404)
    expect((await app.request(`/imgbed/file/photo.png?share=${body.token}`, {}, env)).status).toBe(404)

    const expiring = await app.request('/api/imgbed/manage/shares', {
      ...json({ fileId: 'photo.png', expiresAt: Date.now() + 60_000 }),
      headers: { 'content-type': 'application/json', authorization },
    }, env)
    const expiringBody = await expiring.json() as { token: string }
    await db.prepare('UPDATE imgbed_share_tokens SET expires_at = ?2 WHERE token_hash = ?1').bind(await sha256Hex(expiringBody.token), Date.now() - 1).run()
    expect((await app.request(`/imgbed/file/photo.png?share=${expiringBody.token}`, {}, env)).status).toBe(404)
  })

  it('unlocks passwords through an HttpOnly cookie and never accepts a password in the URL', async () => {
    const { db, bucket, env, app, authorization } = await environment()
    await seedFile(db, bucket, 'secret.png', 'secret-bytes')
    const password = 'correct horse battery staple'
    const created = await app.request('/api/imgbed/manage/shares', {
      ...json({ fileId: 'secret.png', password }),
      headers: { 'content-type': 'application/json', authorization },
    }, env)
    const { token } = await created.json() as { token: string }
    expect((await app.request(`/imgbed/file/secret.png?share=${token}`, {}, env)).status).toBe(401)
    expect((await app.request(`/imgbed/file/secret.png?share=${token}&password=${encodeURIComponent(password)}`, {}, env)).status).toBe(400)
    const locked = await app.request(`/api/imgbed/public/share?token=${token}`, {}, env)
    expect(await locked.json()).toEqual({ passwordRequired: true, expiresAt: null })

    const wrong = await app.request('/api/imgbed/public/share/unlock', json({ token, password: 'wrong-password' }), env)
    expect(wrong.status).toBe(401)
    const unlocked = await app.request('/api/imgbed/public/share/unlock', json({ token, password }), env)
    expect(unlocked.status).toBe(200)
    const setCookie = unlocked.headers.get('set-cookie') ?? ''
    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).toContain('SameSite=Strict')
    expect(setCookie).not.toContain(password)
    const cookie = cookieFrom(unlocked)
    const headers = { cookie: `${cookie.name}=${cookie.value}` }
    const served = await app.request(`/imgbed/file/secret.png?share=${token}`, { headers }, env)
    expect(served.status).toBe(200)
    expect(await served.text()).toBe('secret-bytes')
    const metadata = await app.request(`/api/imgbed/public/share?token=${token}`, { headers }, env)
    expect((await metadata.json() as { file: { name: string } }).file.name).toBe('secret.png')
    expect((await app.request(`/imgbed/file/secret.png?share=${token}`, { headers: { cookie: `${cookie.name}=tampered` } }, env)).status).toBe(401)
  })

  it('keeps the normal access rules in force for a valid share token', async () => {
    const { db, bucket, env, app, authorization } = await environment()
    await seedFile(db, bucket, 'blocked.png')
    await db.prepare("UPDATE imgbed_files SET list_type = 'Block' WHERE id = 'blocked.png'").run()
    const created = await app.request('/api/imgbed/manage/shares', {
      ...json({ fileId: 'blocked.png' }),
      headers: { 'content-type': 'application/json', authorization },
    }, env)
    const { token } = await created.json() as { token: string }
    expect((await app.request(`/imgbed/file/blocked.png?share=${token}`, {}, env)).status).toBe(403)
    expect((await app.request(`/api/imgbed/public/share?token=${token}`, {}, env)).status).toBe(403)
  })

  it('keeps shared thumbnails private and rejects repeated password guesses', async () => {
    const { db, bucket, env, app, authorization } = await environment()
    await seedFile(db, bucket, 'private.png', 'private-bytes')
    bucket.objects.set('thumb.webp', new TextEncoder().encode('thumbnail'))
    bucket.types.set('thumb.webp', 'image/webp')
    await db.prepare("UPDATE imgbed_files SET thumbnail_key = 'thumb.webp' WHERE id = 'private.png'").run()
    const created = await app.request('/api/imgbed/manage/shares', {
      ...json({ fileId: 'private.png', password: 'correct-password' }),
      headers: { 'content-type': 'application/json', authorization },
    }, env)
    const { token } = await created.json() as { token: string }
    const unlocked = await app.request('/api/imgbed/public/share/unlock', json({ token, password: 'correct-password' }), env)
    const cookie = cookieFrom(unlocked)
    const thumbnail = await app.request(`/imgbed/file/private.png?share=${token}&thumbnail=1`, {
      headers: { cookie: `${cookie.name}=${cookie.value}` },
    }, env)
    expect(thumbnail.status).toBe(200)
    expect(await thumbnail.text()).toBe('thumbnail')
    expect(thumbnail.headers.get('cache-control')).toBe('private, no-store')
    expect(thumbnail.headers.get('vary')).toContain('Cookie')

    const blockedShare = await app.request('/api/imgbed/manage/shares', {
      ...json({ fileId: 'private.png', password: 'another-password' }),
      headers: { 'content-type': 'application/json', authorization },
    }, env)
    const { token: blockedToken } = await blockedShare.json() as { token: string }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await app.request('/api/imgbed/public/share/unlock', json({ token: blockedToken, password: 'wrong-password' }), env)).status).toBe(401)
    }
    expect((await app.request('/api/imgbed/public/share/unlock', json({ token: blockedToken, password: 'wrong-password' }), env)).status).toBe(429)
  })
})

describe('imgbed albums', () => {
  it('supports CRUD, membership and public album capability access', async () => {
    const { db, bucket, env, app, ownerHeaders } = await environment()
    await seedFile(db, bucket, 'one.png', 'one')
    await seedFile(db, bucket, 'two.png', 'two')
    await seedFile(db, bucket, 'outside.png', 'outside')
    const headers = { ...ownerHeaders, 'content-type': 'application/json' }
    const created = await app.request('/api/imgbed/manage/albums', { ...json({ name: 'Travel', description: 'Trips' }), headers }, env)
    expect(created.status).toBe(201)
    const { album } = await created.json() as { album: { id: string; name: string } }
    const updated = await app.request(`/api/imgbed/manage/albums/${album.id}`, { method: 'PATCH', headers, body: JSON.stringify({ name: 'Travel 2026' }) }, env)
    expect(updated.status).toBe(200)
    const added = await app.request(`/api/imgbed/manage/albums/${album.id}/files`, { ...json({ ids: ['one.png', 'two.png', 'missing.png'] }), headers }, env)
    expect((await added.json() as { added: number }).added).toBe(2)
    const duplicate = await app.request(`/api/imgbed/manage/albums/${album.id}/files`, { ...json({ ids: ['one.png'] }), headers }, env)
    expect((await duplicate.json() as { added: number }).added).toBe(0)
    const detail = await app.request(`/api/imgbed/manage/albums/${album.id}`, { headers }, env)
    expect((await detail.json() as { files: { id: string }[] }).files.map((file) => file.id)).toEqual(['one.png', 'two.png'])

    expect((await app.request('/api/imgbed/public/album?token=invalid', {}, env)).status).toBe(404)
    const shared = await app.request(`/api/imgbed/manage/albums/${album.id}/share`, { ...json({}), headers }, env)
    expect(shared.status).toBe(201)
    const { token } = await shared.json() as { token: string }
    const publicAlbum = await app.request(`/api/imgbed/public/album?token=${token}`, {}, env)
    expect(publicAlbum.status).toBe(200)
    expect((await publicAlbum.json() as { files: unknown[] }).files).toHaveLength(2)
    expect((await app.request(`/imgbed/file/one.png?album=${token}`, {}, env)).status).toBe(200)
    expect((await app.request(`/imgbed/file/outside.png?album=${token}`, {}, env)).status).toBe(404)

    const removed = await app.request(`/api/imgbed/manage/albums/${album.id}/files`, { method: 'DELETE', headers, body: JSON.stringify({ ids: ['two.png'] }) }, env)
    expect((await removed.json() as { removed: number }).removed).toBe(1)
    expect((await app.request(`/imgbed/file/two.png?album=${token}`, {}, env)).status).toBe(404)
    const revoked = await app.request(`/api/imgbed/manage/albums/${album.id}/share`, { method: 'DELETE', headers }, env)
    expect(revoked.status).toBe(200)
    expect((await app.request(`/api/imgbed/public/album?token=${token}`, {}, env)).status).toBe(404)
    expect((await app.request(`/imgbed/file/one.png?album=${token}`, {}, env)).status).toBe(404)

    const deleted = await app.request(`/api/imgbed/manage/albums/${album.id}`, { method: 'DELETE', headers }, env)
    expect(deleted.status).toBe(200)
    expect(await (await app.request('/api/imgbed/manage/albums', { headers }, env)).json()).toEqual({ albums: [] })
  })

  it('uses the same password cookie boundary for public albums', async () => {
    const { db, bucket, env, app, ownerHeaders } = await environment()
    await seedFile(db, bucket, 'private.png', 'private')
    const headers = { ...ownerHeaders, 'content-type': 'application/json' }
    const created = await app.request('/api/imgbed/manage/albums', { ...json({ name: 'Private' }), headers }, env)
    const { album } = await created.json() as { album: { id: string } }
    await app.request(`/api/imgbed/manage/albums/${album.id}/files`, { ...json({ ids: ['private.png'] }), headers }, env)
    const shared = await app.request(`/api/imgbed/manage/albums/${album.id}/share`, { ...json({ password: 'album-password' }), headers }, env)
    const { token } = await shared.json() as { token: string }
    expect((await app.request(`/imgbed/file/private.png?album=${token}`, {}, env)).status).toBe(401)
    const unlocked = await app.request('/api/imgbed/public/album/unlock', json({ token, password: 'album-password' }), env)
    expect(unlocked.status).toBe(200)
    const cookie = cookieFrom(unlocked)
    const served = await app.request(`/imgbed/file/private.png?album=${token}`, { headers: { cookie: `${cookie.name}=${cookie.value}` } }, env)
    expect(served.status).toBe(200)
    expect(await served.text()).toBe('private')
  })

  it('omits blocked files from public album metadata', async () => {
    const { db, bucket, env, app, ownerHeaders } = await environment()
    await seedFile(db, bucket, 'visible.png')
    await seedFile(db, bucket, 'blocked.png')
    await db.prepare("UPDATE imgbed_files SET list_type = 'Block' WHERE id = 'blocked.png'").run()
    const headers = { ...ownerHeaders, 'content-type': 'application/json' }
    const created = await app.request('/api/imgbed/manage/albums', { ...json({ name: 'Mixed' }), headers }, env)
    const { album } = await created.json() as { album: { id: string } }
    await app.request(`/api/imgbed/manage/albums/${album.id}/files`, { ...json({ ids: ['visible.png', 'blocked.png'] }), headers }, env)
    const shared = await app.request(`/api/imgbed/manage/albums/${album.id}/share`, { ...json({}), headers }, env)
    const { token } = await shared.json() as { token: string }
    const response = await app.request(`/api/imgbed/public/album?token=${token}`, {}, env)
    expect(response.status).toBe(200)
    const body = await response.json() as { files: { name: string }[] }
    expect(body.files.map((file) => file.name)).toEqual(['visible.png'])
  })

  it('preserves references on rename and removes them on file deletion', async () => {
    const { db, bucket, env, app, ownerHeaders } = await environment()
    await seedFile(db, bucket, 'old.png')
    const headers = { ...ownerHeaders, 'content-type': 'application/json' }
    const created = await app.request('/api/imgbed/manage/albums', { ...json({ name: 'Keep' }), headers }, env)
    const { album } = await created.json() as { album: { id: string } }
    await app.request(`/api/imgbed/manage/albums/${album.id}/files`, { ...json({ ids: ['old.png'] }), headers }, env)
    const shared = await app.request('/api/imgbed/manage/shares', { ...json({ fileId: 'old.png' }), headers }, env)
    const { token } = await shared.json() as { token: string }
    await renameFileRow(db, 'old.png', 'new.png', 'imgbed/images/new.png')
    bucket.objects.set('imgbed/images/new.png', bucket.objects.get('imgbed/images/old.png')!)
    bucket.types.set('imgbed/images/new.png', 'image/png')
    expect((await app.request(`/imgbed/file/new.png?share=${token}`, {}, env)).status).toBe(200)
    const detail = await app.request(`/api/imgbed/manage/albums/${album.id}`, { headers }, env)
    expect((await detail.json() as { files: { id: string }[] }).files[0]?.id).toBe('new.png')
    await deleteFileRow(db, 'new.png')
    expect((await app.request(`/imgbed/file/new.png?share=${token}`, {}, env)).status).toBe(404)
    const afterDelete = await app.request(`/api/imgbed/manage/albums/${album.id}`, { headers }, env)
    expect((await afterDelete.json() as { files: unknown[] }).files).toEqual([])
  })
})
