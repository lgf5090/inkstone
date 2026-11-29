// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { SCHEMA_MIGRATIONS, SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { hashPassword } from '../src/worker/lib/password'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'
import { imgbedDavRoutes } from '../src/worker/imgbed/dav'
import { insertFile, saveSettingsGroup } from '../src/worker/imgbed/store'
import type { AppBindings } from '../src/worker/env'

async function setup() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const db = makeD1(sqlite)
  const bucket = testR2Bucket()
  await saveSettingsGroup(db, 'others', {
    webDAV: { enabled: true, username: 'dav', passwordHash: await hashPassword('secret'), uploadChannel: '', channelName: '' },
  })
  sqlite.prepare("INSERT INTO users (id, username, password_hash, login, role, created_at, last_seen_at) VALUES ('owner1','owner','x','owner','owner',1,1)").run()
  const env = testBindings(db, { FILES: bucket })
  const app = new Hono<AppBindings>()
  app.onError((error, c) => errorResponse(c, error))
  app.route('/imgbed/dav', imgbedDavRoutes)
  return { sqlite, db, bucket, env, app, auth: `Basic ${btoa('dav:secret')}` }
}

async function seedFile(db: D1Database, bucket: ReturnType<typeof testR2Bucket>, id: string, body = 'source-bytes'): Promise<void> {
  const key = `imgbed/images/${id}`
  const bytes = new TextEncoder().encode(body)
  bucket.objects.set(key, bytes)
  bucket.types.set(key, 'text/plain')
  await insertFile(db, {
    id, objectKey: key, fileName: id.split('/').pop()!, fileType: 'text/plain', sizeBytes: bytes.byteLength,
    width: null, height: null, uploadIp: null, uploadAddress: null,
    source: 'cfr2', channel: 'CloudflareR2', channelName: 'R2_env', channelId: 'env_cfr2_00000000000000000000', uploaderId: null, createdAt: 1,
  })
}

const destination = (path: string): string => new URL(`/imgbed/dav/${path}`, 'http://localhost').href

describe('imgbed WebDAV class 2 schema', () => {
  it('spends migration 497 on persistent locks and directories', () => {
    const migration = SCHEMA_MIGRATIONS.find((entry) => entry.version === 497)
    expect(migration).toBeDefined()
    expect(migration!.statements.join('\n')).toContain('CREATE TABLE IF NOT EXISTS imgbed_dav_locks')
    expect(migration!.statements.join('\n')).toContain('CREATE TABLE IF NOT EXISTS imgbed_dav_directories')
    expect(migration!.statements.join('\n')).toContain('CREATE TABLE IF NOT EXISTS imgbed_dav_properties')
    expect(SCHEMA_MIGRATIONS.filter((entry) => entry.version === 497)).toHaveLength(1)
  })
})

describe('imgbed WebDAV empty collections', () => {
  it('persists MKCOL across listings, PROPFIND, MOVE, COPY and DELETE', async () => {
    const { db, app, env, auth } = await setup()
    const headers = { authorization: auth }
    expect((await app.request('/imgbed/dav/empty', { method: 'MKCOL', headers }, env)).status).toBe(201)
    expect(await db.prepare('SELECT path FROM imgbed_dav_directories WHERE path = ?1').bind('empty').first()).toEqual({ path: 'empty' })
    expect((await app.request('/imgbed/dav/empty', { method: 'MKCOL', headers }, env)).status).toBe(405)
    expect((await app.request('/imgbed/dav/body', { method: 'MKCOL', headers: { ...headers, 'content-type': 'application/xml' }, body: '<D:mkcol xmlns:D="DAV:"/>' }, env)).status).toBe(415)

    const listing = await app.request('/imgbed/dav/', { headers }, env)
    expect(await listing.text()).toContain('empty/')
    const propfind = await app.request('/imgbed/dav/empty', { method: 'PROPFIND', headers: { ...headers, depth: '0' } }, env)
    expect(propfind.status).toBe(207)
    expect(await propfind.text()).toContain('<D:collection/>')

    expect((await app.request('/imgbed/dav/empty', { method: 'MOVE', headers: { ...headers, destination: destination('renamed') } }, env)).status).toBe(201)
    expect(await db.prepare('SELECT path FROM imgbed_dav_directories WHERE path = ?1').bind('renamed').first()).toEqual({ path: 'renamed' })
    expect((await app.request('/imgbed/dav/renamed', { method: 'COPY', headers: { ...headers, destination: destination('copied') } }, env)).status).toBe(201)
    expect(await db.prepare('SELECT path FROM imgbed_dav_directories WHERE path = ?1').bind('copied').first()).toEqual({ path: 'copied' })
    expect((await app.request('/imgbed/dav/copied', { method: 'DELETE', headers }, env)).status).toBe(204)
    expect((await app.request('/imgbed/dav/copied', { method: 'PROPFIND', headers }, env)).status).toBe(404)
  })
})

describe('imgbed WebDAV locks', () => {
  it('stores, discovers, enforces, refreshes and releases a lock', async () => {
    const { db, app, env, auth } = await setup()
    const headers = { authorization: auth }
    const lock = await app.request('/imgbed/dav/locked', {
      method: 'LOCK', headers: { ...headers, depth: 'infinity', timeout: 'Second-120' },
      body: '<D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype><D:owner>editor</D:owner></D:lockinfo>',
    }, env)
    expect(lock.status).toBe(200)
    const token = lock.headers.get('lock-token')!
    expect(token).toMatch(/^<opaquelocktoken:.+>$/)
    expect(await lock.text()).toContain('<D:depth>infinity</D:depth>')
    expect(await db.prepare('SELECT path FROM imgbed_dav_locks WHERE token = ?1').bind(token.slice(1, -1)).first()).toEqual({ path: 'locked' })

    const discovered = await app.request('/imgbed/dav/locked', { method: 'PROPFIND', headers: { ...headers, depth: '0' } }, env)
    expect(await discovered.text()).toContain(token.slice(1, -1))
    expect((await app.request('/imgbed/dav/locked/child', { method: 'MKCOL', headers }, env)).status).toBe(423)
    expect((await app.request('/imgbed/dav/locked', { method: 'LOCK', headers, body: '<D:lockinfo xmlns:D="DAV:"/>' }, env)).status).toBe(423)
    expect((await app.request('/imgbed/dav/locked/child', { method: 'MKCOL', headers: { ...headers, if: `(${token})` } }, env)).status).toBe(201)

    const refreshed = await app.request('/imgbed/dav/locked', { method: 'LOCK', headers: { ...headers, 'lock-token': token, timeout: 'Second-240' } }, env)
    expect(refreshed.status).toBe(200)
    expect(refreshed.headers.get('lock-token')).toBeNull()
    expect((await app.request('/imgbed/dav/other', { method: 'UNLOCK', headers: { ...headers, 'lock-token': token } }, env)).status).toBe(409)
    expect((await app.request('/imgbed/dav/locked', { method: 'UNLOCK', headers: { ...headers, 'lock-token': token } }, env)).status).toBe(204)
    expect((await app.request('/imgbed/dav/locked/another', { method: 'MKCOL', headers }, env)).status).toBe(201)
  })

  it('stops enforcing an expired lock', async () => {
    const { db, app, env, auth } = await setup()
    const headers = { authorization: auth }
    const lock = await app.request('/imgbed/dav/expired', { method: 'LOCK', headers, body: '<D:lockinfo xmlns:D="DAV:"/>' }, env)
    const token = lock.headers.get('lock-token')!
    await db.prepare('UPDATE imgbed_dav_locks SET expires_at = 1 WHERE token = ?1').bind(token.slice(1, -1)).run()
    expect((await app.request('/imgbed/dav/expired/child', { method: 'MKCOL', headers }, env)).status).toBe(201)
  })
})

describe('imgbed WebDAV dead properties', () => {
  it('persists PROPPATCH values, rejects live properties and removes dead properties', async () => {
    const { db, bucket, app, env, auth } = await setup()
    await seedFile(db, bucket, 'docs/color.txt')
    const headers = { authorization: auth }
    const patch = await app.request('/imgbed/dav/docs/color.txt', {
      method: 'PROPPATCH', headers: { ...headers, 'content-type': 'application/xml' },
      body: '<D:propertyupdate xmlns:D="DAV:" xmlns:Z="urn:test"><D:set><D:prop><Z:color>blue</Z:color><D:getlastmodified>never</D:getlastmodified></D:prop></D:set></D:propertyupdate>',
    }, env)
    expect(patch.status, await patch.clone().text()).toBe(207)
    const patchXml = await patch.text()
    expect(patchXml).toContain('HTTP/1.1 200 OK')
    expect(patchXml).toContain('HTTP/1.1 403 Forbidden')
    const found = await app.request('/imgbed/dav/docs/color.txt', { method: 'PROPFIND', headers: { ...headers, depth: '0' } }, env)
    const foundXml = await found.text()
    expect(foundXml).toContain('<Z:color xmlns:Z="urn:test">blue</Z:color>')
    expect(foundXml).not.toContain('never')

    const removed = await app.request('/imgbed/dav/docs/color.txt', {
      method: 'PROPPATCH', headers,
      body: '<D:propertyupdate xmlns:D="DAV:" xmlns:Z="urn:test"><D:remove><D:prop><Z:color/></D:prop></D:remove></D:propertyupdate>',
    }, env)
    expect(removed.status).toBe(207)
    const after = await app.request('/imgbed/dav/docs/color.txt', { method: 'PROPFIND', headers }, env)
    expect(await after.text()).not.toContain('<Z:color')
  })
})

describe('imgbed WebDAV COPY', () => {
  it('copies file bytes and properties without removing the source', async () => {
    const { db, bucket, app, env, auth } = await setup()
    await seedFile(db, bucket, 'from/source.txt')
    const headers = { authorization: auth }
    expect((await app.request('/imgbed/dav/from/source.txt', {
      method: 'PROPPATCH', headers,
      body: '<D:propertyupdate xmlns:D="DAV:" xmlns:Z="urn:test"><D:set><D:prop><Z:color>green</Z:color></D:prop></D:set></D:propertyupdate>',
    }, env)).status, 'property setup').toBe(207)
    const copied = await app.request('/imgbed/dav/from/source.txt', { method: 'COPY', headers: { ...headers, destination: destination('to/copy.txt') } }, env)
    expect(copied.status).toBe(201)
    const row = await db.prepare('SELECT object_key FROM imgbed_files WHERE id = ?1').bind('to/copy.txt').first<{ object_key: string }>()
    expect(row).not.toBeNull()
    expect(new TextDecoder().decode(bucket.objects.get(row!.object_key))).toBe('source-bytes')
    expect(await db.prepare('SELECT id FROM imgbed_files WHERE id = ?1').bind('from/source.txt').first()).not.toBeNull()
    const propfind = await app.request('/imgbed/dav/to/copy.txt', { method: 'PROPFIND', headers }, env)
    expect(await propfind.text()).toContain('<Z:color xmlns:Z="urn:test">green</Z:color>')
    expect((await app.request('/imgbed/dav/from/source.txt', { method: 'COPY', headers: { ...headers, destination: destination('to/copy.txt'), overwrite: 'F' } }, env)).status).toBe(412)
    expect((await app.request('/imgbed/dav/from/source.txt', { method: 'COPY', headers: { ...headers, destination: new URL('/outside/copy.txt', 'http://localhost').href } }, env)).status).toBe(400)
    expect((await app.request('/imgbed/dav/from/source.txt', { method: 'COPY', headers: { ...headers, destination: destination('to/copy.txt'), overwrite: 'T' } }, env)).status).toBe(204)
  })

  it('copies a collection recursively and honours Depth 0', async () => {
    const { db, bucket, app, env, auth } = await setup()
    await seedFile(db, bucket, 'album/photo.txt')
    const headers = { authorization: auth }
    expect((await app.request('/imgbed/dav/album/empty', { method: 'MKCOL', headers }, env)).status).toBe(201)
    const copied = await app.request('/imgbed/dav/album', { method: 'COPY', headers: { ...headers, destination: destination('backup'), depth: 'infinity' } }, env)
    expect(copied.status).toBe(201)
    expect(await db.prepare('SELECT id FROM imgbed_files WHERE id = ?1').bind('backup/photo.txt').first()).not.toBeNull()
    expect(await db.prepare('SELECT path FROM imgbed_dav_directories WHERE path = ?1').bind('backup/empty').first()).toEqual({ path: 'backup/empty' })
    expect(await db.prepare('SELECT id FROM imgbed_files WHERE id = ?1').bind('album/photo.txt').first()).not.toBeNull()

    const shallow = await app.request('/imgbed/dav/album', { method: 'COPY', headers: { ...headers, destination: destination('shallow'), depth: '0' } }, env)
    expect(shallow.status).toBe(201)
    expect(await db.prepare('SELECT path FROM imgbed_dav_directories WHERE path = ?1').bind('shallow').first()).toEqual({ path: 'shallow' })
    expect(await db.prepare('SELECT id FROM imgbed_files WHERE id = ?1').bind('shallow/photo.txt').first()).toBeNull()
  })
})
