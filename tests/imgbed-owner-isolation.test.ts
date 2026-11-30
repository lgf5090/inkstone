// @vitest-environment node
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'
import { insertFile } from '../src/worker/imgbed/store'
import { createToken, revokeToken } from '../src/worker/imgbed/tokens'
import { imgbedManageRoutes } from '../src/worker/imgbed/manage'
import { imgbedShareRoutes } from '../src/worker/imgbed/share-routes'
import { imgbedSettingsRoutes } from '../src/worker/imgbed/settings-routes'
import { imgbedAlbumRoutes } from '../src/worker/imgbed/album-routes'
import type { AppBindings } from '../src/worker/env'

function setup() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  sqlite.exec("INSERT INTO users (id, username, password_hash, login, role, created_at, last_seen_at) VALUES ('owner','owner','x','owner','owner',1,1), ('alice','alice','x','alice','member',1,1), ('bob','bob','x','bob','member',1,1)")
  const db = makeD1(sqlite)
  const env = testBindings(db)
  const app = new Hono<AppBindings>()
  app.use('*', async (c, next) => {
    const id = c.req.header('x-test-user')
    if (id) c.set('user', { id, username: id, name: id, avatarUrl: '', login: id, role: id === 'owner' ? 'owner' : 'member', createdAt: 1, settingsRaw: '' })
    await next()
  })
  app.onError((error, c) => errorResponse(c, error))
  app.route('/api/imgbed', imgbedManageRoutes)
  app.route('/api/imgbed', imgbedShareRoutes)
  app.route('/api/imgbed', imgbedSettingsRoutes)
  app.route('/api/imgbed', imgbedAlbumRoutes)
  return { db, env, app }
}

async function seed(db: D1Database, id: string, uploaderId: string) {
  await insertFile(db, {
    id, objectKey: '', fileName: id, fileType: 'text/plain', sizeBytes: 1,
    width: null, height: null, uploadIp: null, uploadAddress: null,
    source: 'external', channel: 'external', channelName: 'External', channelId: '', uploaderId, createdAt: 1,
  })
}

async function manager(db: D1Database, userId: string) {
  return (await createToken(db, { name: userId, scopes: ['manage'], expiresAt: null, autoDelete: false, createdBy: userId })).token
}

function auth(token: string) { return { authorization: `Bearer ${token}` } }

describe('imgbed owner isolation contract', () => {
  let context: ReturnType<typeof setup>
  let alice: string
  let bob: string

  beforeEach(async () => {
    context = setup()
    await seed(context.db, 'alice.txt', 'alice')
    await seed(context.db, 'bob.txt', 'bob')
    alice = await manager(context.db, 'alice')
    bob = await manager(context.db, 'bob')
  })

  it('scopes lists, lookup, tags, directories and stats while the owner keeps the whole library', async () => {
    const { app, env, db } = context
    const aliceList = await app.request('/api/imgbed/manage/list', { headers: auth(alice) }, env)
    expect(aliceList.status).toBe(200)
    expect((await aliceList.json() as { files: { id: string }[] }).files.map((file) => file.id)).toEqual(['alice.txt'])
    expect((await (await app.request('/api/imgbed/manage/list', { headers: { 'x-test-user': 'owner' } }, env)).json() as { totalCount: number }).totalCount).toBe(2)
    expect((await app.request('/api/imgbed/manage/files?id=bob.txt', { headers: auth(alice) }, env)).status).toBe(404)
    expect((await app.request('/api/imgbed/manage/tags?id=bob.txt', { headers: auth(alice) }, env)).status).toBe(404)
    expect((await (await app.request('/api/imgbed/manage/stats', { headers: auth(alice) }, env)).json() as { totalFiles: number }).totalFiles).toBe(1)
    await db.prepare("INSERT INTO imgbed_file_tags (file_id, tag, created_at) VALUES ('alice.txt','private',1),('bob.txt','bob-only',1)").run()
    expect(await (await app.request('/api/imgbed/manage/tags/autocomplete', { headers: auth(alice) }, env)).json()).toEqual({ tags: ['private'] })
    expect(await (await app.request('/api/imgbed/directory-tree', { headers: auth(alice) }, env)).json()).toEqual({ tree: { name: '/', path: '', children: [] } })
  })

  it('returns 404/403 for foreign rename, move and share ids without changing them', async () => {
    const { app, env, db } = context
    const rename = await app.request('/api/imgbed/manage/files/rename', { method: 'POST', headers: { ...auth(alice), 'content-type': 'application/json' }, body: JSON.stringify({ id: 'bob.txt', newId: 'stolen.txt' }) }, env)
    expect(rename.status).toBe(404)
    expect((await app.request('/api/imgbed/manage/files/move', { method: 'POST', headers: { ...auth(alice), 'content-type': 'application/json' }, body: JSON.stringify({ ids: ['bob.txt'], dist: 'stolen' }) }, env)).status).toBe(404)
    expect((await app.request('/api/imgbed/manage/shares', { method: 'POST', headers: { ...auth(alice), 'content-type': 'application/json' }, body: JSON.stringify({ fileId: 'bob.txt' }) }, env)).status).toBe(404)
    const share = await app.request('/api/imgbed/manage/shares', { method: 'POST', headers: { ...auth(bob), 'content-type': 'application/json' }, body: JSON.stringify({ fileId: 'bob.txt' }) }, env)
    const shareBody = await share.json() as { share: { id: string } }
    const shareId = shareBody.share.id
    expect((await app.request(`/api/imgbed/manage/shares/${shareId}`, { method: 'DELETE', headers: auth(alice) }, env)).status).toBe(404)
    const bobRow = await db.prepare('SELECT id FROM imgbed_files WHERE id = ?1').bind('bob.txt').first()
    expect(bobRow).not.toBeNull()
    const revokedAt = await db.prepare('SELECT revoked_at FROM imgbed_share_tokens WHERE id = ?1').bind(shareId).first<{ revoked_at: number | null }>()
    expect(revokedAt).toEqual({ revoked_at: null })
  })

  it('applies only owned rows in mixed batches and reports 207 partial failures', async () => {
    const { app, env, db } = context
    const flags = await app.request('/api/imgbed/manage/files/flags', { method: 'POST', headers: { ...auth(alice), 'content-type': 'application/json' }, body: JSON.stringify({ ids: ['alice.txt', 'bob.txt'], favorite: true }) }, env)
    expect(flags.status).toBe(207)
    expect(await flags.json()).toEqual({ ok: false, updated: 1, results: [{ id: 'alice.txt', ok: true }, { id: 'bob.txt', ok: false }] })
    const bobFlags = await db.prepare('SELECT favorite FROM imgbed_files WHERE id = ?1').bind('bob.txt').first<{ favorite: number }>()
    expect(bobFlags).toEqual({ favorite: 0 })
    const deleted = await app.request('/api/imgbed/manage/files/delete', { method: 'POST', headers: { ...auth(alice), 'content-type': 'application/json' }, body: JSON.stringify({ ids: ['alice.txt', 'bob.txt'] }) }, env)
    expect(deleted.status).toBe(207)
    expect(await deleted.json()).toEqual({ deleted: 1, failed: [{ id: 'bob.txt', error: 'not_found' }] })
    const restored = await app.request('/api/imgbed/manage/trash/restore', { method: 'POST', headers: { ...auth(alice), 'content-type': 'application/json' }, body: JSON.stringify({ ids: ['alice.txt', 'bob.txt'] }) }, env)
    expect(restored.status).toBe(207)
    const tags = await app.request('/api/imgbed/manage/tags/batch', { method: 'POST', headers: { ...auth(alice), 'content-type': 'application/json' }, body: JSON.stringify({ ids: ['alice.txt', 'bob.txt'], tags: ['x'] }) }, env)
    expect(tags.status).toBe(207)
    await app.request('/api/imgbed/manage/files/delete', { method: 'POST', headers: { ...auth(alice), 'content-type': 'application/json' }, body: JSON.stringify({ ids: ['alice.txt'] }) }, env)
    const trash = await app.request('/api/imgbed/manage/trash', { headers: auth(alice) }, env)
    expect((await trash.json() as { files: { id: string }[] }).files.map((file) => file.id)).toEqual(['alice.txt'])
  })

  it('denies instance administration to manage tokens and members, and revoked tokens are unauthenticated', async () => {
    const { app, env, db } = context
    for (const path of ['/api/imgbed/tokens', '/api/imgbed/settings/upload', '/api/imgbed/manage/albums', '/api/imgbed/manage/quota']) {
      expect((await app.request(path, { headers: auth(alice) }, env)).status).toBe(403)
      expect((await app.request(path, { headers: { 'x-test-user': 'owner' } }, env)).status).toBe(200)
    }
    expect((await app.request('/api/imgbed/channels', { method: 'POST', headers: { ...auth(alice), 'content-type': 'application/json' }, body: JSON.stringify({ type: 'cfr2', name: 'x' }) }, env)).status).toBe(403)
    expect((await app.request('/api/imgbed/manage/list', { headers: { 'x-test-user': 'bob' } }, env)).status).toBe(200)
    expect((await app.request('/api/imgbed/manage/files/delete', { method: 'POST', headers: { 'x-test-user': 'bob', 'content-type': 'application/json' }, body: JSON.stringify({ ids: ['bob.txt'] }) }, env)).status).toBe(403)
    const revoked = await createToken(db, { name: 'revoked', scopes: ['list'], expiresAt: null, autoDelete: false, createdBy: 'alice' })
    await revokeToken(db, revoked.record.id)
    expect((await app.request('/api/imgbed/manage/list', { headers: auth(revoked.token) }, env)).status).toBe(401)
  })
})
