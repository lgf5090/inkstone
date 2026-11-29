// @vitest-environment node
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import type { ImgbedFile, ImgbedTagColor } from '../src/shared/imgbed/model'
import { SCHEMA_MIGRATIONS, SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { imgbedManageRoutes } from '../src/worker/imgbed/manage'
import { insertFile, saveSettingsGroup } from '../src/worker/imgbed/store'
import { createToken } from '../src/worker/imgbed/tokens'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'
import type { AppBindings } from '../src/worker/env'

function setup() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  for (const version of [511, 512]) {
    for (const statement of SCHEMA_MIGRATIONS.find((migration) => migration.version === version)!.statements) sqlite.exec(statement)
  }
  const db = makeD1(sqlite, { maxBoundParameters: 100 })
  const env = testBindings(db)
  const app = new Hono<AppBindings>()
  app.use('*', async (c, next) => {
    const id = c.req.header('x-test-user')
    if (id) c.set('user', {
      id, username: id, name: id, avatarUrl: '', login: id,
      role: id === 'owner' ? 'owner' : 'member', createdAt: 1, settingsRaw: '',
    })
    await next()
  })
  app.onError((error, c) => errorResponse(c, error))
  app.route('/api/imgbed', imgbedManageRoutes)
  return { sqlite, db, env, app }
}

async function seed(db: D1Database, id: string, uploaderId = 'owner') {
  await insertFile(db, {
    id, objectKey: '', fileName: id.split('/').pop()!, fileType: 'image/png', sizeBytes: 1,
    width: null, height: null, uploadIp: null, uploadAddress: null,
    source: 'external', channel: 'external', channelName: 'External', channelId: '',
    uploaderId, createdAt: 1,
  })
}

function json(body: unknown): { method: string; headers: Record<string, string>; body: string } {
  return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
}

const ownerHeaders = { 'x-test-user': 'owner' }

describe('imgbed library status aggregation', () => {
  it('aggregates shares, gallery reasons, albums and tag colors without per-file requests', async () => {
    const { sqlite, db, env, app } = setup()
    await saveSettingsGroup(db, 'others', { publicBrowse: { enabled: true, allowedDir: 'photos' } })
    for (const id of [
      'photos/visible.png', 'private/out.png', 'photos/unpublished.png', 'photos/blocked.png',
      'photos/adult.png', 'photos/white-adult.png',
    ]) await seed(db, id)
    await db.prepare("UPDATE imgbed_files SET gallery_published = 0 WHERE id = 'photos/unpublished.png'").run()
    await db.prepare("UPDATE imgbed_files SET list_type = 'Block' WHERE id = 'photos/blocked.png'").run()
    await db.prepare("UPDATE imgbed_files SET label = 'adult' WHERE id IN ('photos/adult.png', 'photos/white-adult.png')").run()
    await db.prepare("UPDATE imgbed_files SET list_type = 'White' WHERE id = 'photos/white-adult.png'").run()
    await db.prepare("INSERT INTO imgbed_file_tags (file_id, tag, created_at) VALUES ('photos/visible.png', 'travel', 1)").run()

    const now = Date.now()
    sqlite.prepare(`INSERT INTO imgbed_share_tokens
      (id, token_hash, file_id, password_hash, expires_at, revoked_at, created_at) VALUES
      ('s1', 'h1', 'photos/visible.png', 'secret', ?, NULL, 1),
      ('s2', 'h2', 'photos/visible.png', '', ?, NULL, 2),
      ('s3', 'h3', 'photos/visible.png', '', NULL, NULL, 3),
      ('expired', 'h4', 'photos/visible.png', '', ?, NULL, 4),
      ('revoked', 'h5', 'photos/visible.png', '', NULL, ?, 5)`)
      .run(now + 60_000, now + 30_000, now - 1, now - 1)
    sqlite.prepare(`INSERT INTO imgbed_albums (id, name, created_at, updated_at) VALUES
      ('a1', 'One', 1, 1), ('a2', 'Two', 1, 1)`).run()
    sqlite.prepare(`INSERT INTO imgbed_album_files (album_id, file_id, created_at) VALUES
      ('a1', 'photos/visible.png', 1), ('a2', 'photos/visible.png', 1)`).run()

    const color = await app.request('/api/imgbed/manage/tags/colors', {
      ...json({ name: 'Travel', color: '#2563EB' }), headers: { ...ownerHeaders, 'content-type': 'application/json' },
    }, env)
    expect(color.status).toBe(201)

    const response = await app.request('/api/imgbed/manage/list?recursive=true&count=100', { headers: ownerHeaders }, env)
    expect(response.status).toBe(200)
    const body = await response.json() as { files: ImgbedFile[]; tagColors: Record<string, ImgbedTagColor> }
    const byId = new Map(body.files.map((file) => [file.id, file]))
    expect(byId.get('photos/visible.png')).toMatchObject({
      shareStatus: { activeCount: 3, hasPassword: true, expiresAt: now + 30_000 },
      publicGalleryStatus: { visible: true, reason: null },
      albumCount: 2,
    })
    expect(byId.get('private/out.png')?.publicGalleryStatus).toEqual({ visible: false, reason: 'directory_not_allowed' })
    expect(byId.get('photos/unpublished.png')?.publicGalleryStatus).toEqual({ visible: false, reason: 'not_published' })
    expect(byId.get('photos/blocked.png')?.publicGalleryStatus).toEqual({ visible: false, reason: 'blocked' })
    expect(byId.get('photos/adult.png')?.publicGalleryStatus).toEqual({ visible: false, reason: 'adult' })
    expect(byId.get('photos/white-adult.png')?.publicGalleryStatus).toEqual({ visible: true, reason: null })
    expect(byId.get('private/out.png')).toMatchObject({
      shareStatus: { activeCount: 0, hasPassword: false, expiresAt: null }, albumCount: 0,
    })
    expect(body.tagColors).toEqual({ travel: '#2563eb' })

    await saveSettingsGroup(db, 'security', { access: { whiteListMode: true } })
    const whitelist = await (await app.request('/api/imgbed/manage/list?recursive=true&count=100', { headers: ownerHeaders }, env)).json() as { files: ImgbedFile[] }
    const whitelistById = new Map(whitelist.files.map((file) => [file.id, file]))
    expect(whitelistById.get('photos/visible.png')?.publicGalleryStatus).toEqual({ visible: false, reason: 'whitelist' })
    expect(whitelistById.get('photos/white-adult.png')?.publicGalleryStatus).toEqual({ visible: true, reason: null })

    await saveSettingsGroup(db, 'others', { publicBrowse: { enabled: false } })
    const disabled = await (await app.request('/api/imgbed/manage/list?recursive=true&count=100', { headers: ownerHeaders }, env)).json() as { files: ImgbedFile[] }
    expect(disabled.files.every((file) => file.publicGalleryStatus?.reason === 'disabled')).toBe(true)
  })

  it('keeps the D1 query budget bounded for a 60-file page', async () => {
    const { sqlite, db, env, app } = setup()
    const insert = sqlite.prepare(`INSERT INTO imgbed_files
      (id, object_key, file_name, file_type, file_size_bytes, source, channel, channel_name, channel_id,
       uploader_id, created_at, updated_at)
      VALUES (?, '', ?, 'image/png', 1, 'external', 'external', 'External', '', 'owner', 1, 1)`)
    sqlite.exec('BEGIN')
    for (let index = 0; index < 60; index++) {
      const id = `photos/${index}.png`
      insert.run(id, id)
      sqlite.prepare('INSERT INTO imgbed_file_tags (file_id, tag, created_at) VALUES (?, ?, 1)').run(id, 'bulk')
    }
    sqlite.exec('COMMIT')
    let queries = 0
    const prepare = db.prepare.bind(db)
    db.prepare = ((query: string) => { queries += 1; return prepare(query) }) as typeof db.prepare
    const response = await app.request('/api/imgbed/manage/list?recursive=true&skipDirectories=true&count=60', { headers: ownerHeaders }, env)
    expect(response.status).toBe(200)
    expect(queries).toBeLessThanOrEqual(15)
  })

  it('keeps status aggregation scoped to the files visible to list-only members', async () => {
    const { db, env, app } = setup()
    await seed(db, 'member.png', 'member')
    await seed(db, 'owner.png', 'owner')
    const response = await app.request('/api/imgbed/manage/list', { headers: { 'x-test-user': 'member' } }, env)
    const body = await response.json() as { files: ImgbedFile[] }
    expect(body.files).toHaveLength(1)
    expect(body.files[0]).toMatchObject({
      id: 'member.png',
      publicGalleryStatus: { visible: false, reason: 'disabled' },
      shareStatus: { activeCount: 0, hasPassword: false, expiresAt: null },
      albumCount: 0,
    })
  })
})

describe('imgbed custom tag colors', () => {
  it('supports owner/manage CRUD, normalized batch reads and list integration', async () => {
    const { db, env, app } = setup()
    await seed(db, 'photo.png')
    await db.prepare("INSERT INTO imgbed_file_tags (file_id, tag, created_at) VALUES ('photo.png', 'travel', 1)").run()
    const headers = { ...ownerHeaders, 'content-type': 'application/json' }

    const created = await app.request('/api/imgbed/manage/tags/colors', {
      ...json({ name: 'Travel', color: '#2563EB' }), headers,
    }, env)
    expect(created.status).toBe(201)
    expect(await created.json()).toMatchObject({ tag: { name: 'travel', color: '#2563eb' } })

    const updated = await app.request('/api/imgbed/manage/tags/colors', {
      method: 'PATCH', headers, body: JSON.stringify({ name: 'travel', color: '#15803D' }),
    }, env)
    expect(updated.status).toBe(200)
    expect(await updated.json()).toMatchObject({ tag: { name: 'travel', color: '#15803d' } })

    const batch = await app.request('/api/imgbed/manage/tags/colors?tags=Travel,missing', { headers: ownerHeaders }, env)
    expect(await batch.json()).toEqual({ colors: { travel: '#15803d' } })
    const list = await (await app.request('/api/imgbed/manage/list', { headers: ownerHeaders }, env)).json() as { tagColors: Record<string, string> }
    expect(list.tagColors).toEqual({ travel: '#15803d' })

    const manager = (await createToken(db, { name: 'manager', scopes: ['manage'], expiresAt: null, autoDelete: false, createdBy: 'owner' })).token
    const managerDelete = await app.request('/api/imgbed/manage/tags/colors?name=Travel', {
      method: 'DELETE', headers: { authorization: `Bearer ${manager}` },
    }, env)
    expect(managerDelete.status).toBe(200)
    expect(await managerDelete.json()).toEqual({ deleted: true })
    const afterDelete = await (await app.request('/api/imgbed/manage/list', { headers: ownerHeaders }, env)).json() as { tagColors: Record<string, string> }
    expect(afterDelete.tagColors).toEqual({})
  })

  it('rejects invalid colors and names and denies member writes', async () => {
    const { db, env, app } = setup()
    await seed(db, 'member.png', 'member')
    const member = await app.request('/api/imgbed/manage/tags/colors', {
      ...json({ name: 'travel', color: '#2563eb' }), headers: { 'x-test-user': 'member', 'content-type': 'application/json' },
    }, env)
    expect(member.status).toBe(403)
    for (const body of [
      { name: 'travel', color: 'red' },
      { name: 'bad tag', color: '#2563eb' },
      { name: 'travel', color: '#2563eb;' },
    ]) {
      const response = await app.request('/api/imgbed/manage/tags/colors', {
        ...json(body), headers: { ...ownerHeaders, 'content-type': 'application/json' },
      }, env)
      expect(response.status).toBe(400)
    }
    expect(await db.prepare('SELECT COUNT(*) AS n FROM imgbed_tags').first<{ n: number }>()).toEqual({ n: 0 })
  })
})
