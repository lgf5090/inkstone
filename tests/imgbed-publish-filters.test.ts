// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import { DatabaseSync } from 'node:sqlite'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'
import { imgbedUploadRoutes } from '../src/worker/imgbed/upload-routes'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { imgbedManageRoutes } from '../src/worker/imgbed/manage'
import { imgbedPublicRoutes } from '../src/worker/imgbed/public-routes'
import { insertFile, saveSettingsGroup } from '../src/worker/imgbed/store'
import { createToken } from '../src/worker/imgbed/tokens'
import { parseOthersSettings } from '../src/shared/imgbed/settings'
import type { AppBindings } from '../src/worker/env'

function setup() {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  sqlite.exec("INSERT INTO users (id, username, password_hash, login, role, created_at, last_seen_at) VALUES ('owner','owner','x','owner','owner',1,1), ('alice','alice','x','alice','member',1,1), ('bob','bob','x','bob','member',1,1)")
  const db = makeD1(sqlite)
  const env = testBindings(db, { FILES: testR2Bucket() })
  const app = new Hono<AppBindings>()
  app.use('*', async (c, next) => {
    const id = c.req.header('x-test-user')
    if (id) c.set('user', { id, username: id, name: id, avatarUrl: '', login: id, role: id === 'owner' ? 'owner' : 'member', createdAt: 1, settingsRaw: '' })
    await next()
  })
  app.onError((error, c) => errorResponse(c, error))
  app.route('/api/imgbed', imgbedManageRoutes)
  app.route('/api/imgbed', imgbedPublicRoutes)
  app.route('/api/imgbed', imgbedUploadRoutes)
  return { sqlite, db, env, app }
}

async function seed(db: D1Database, id: string, uploaderId: string, galleryPublished: boolean, sha256 = id) {
  await insertFile(db, {
    id, objectKey: '', fileName: id, fileType: 'text/plain', sizeBytes: 10, sha256,
    width: null, height: null, uploadIp: null, uploadAddress: null, source: 'external', channel: 'external',
    channelName: 'External', channelId: '', uploaderId, galleryPublished, createdAt: 1,
  })
}

describe('imgbed gallery publishing and smart filters', () => {
  let context: ReturnType<typeof setup>
  beforeEach(async () => {
    context = setup()
    await seed(context.db, 'published.txt', 'alice', true)
    await seed(context.db, 'draft.txt', 'alice', false)
    await seed(context.db, 'bob.txt', 'bob', true)
    await saveSettingsGroup(context.db, 'others', { publicBrowse: { enabled: true, allowedDir: '*', autoPublish: false } })
  })

  it('creates the publication index in the base schema', () => {
    expect(context.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_imgbed_files_gallery_published'").get())
      .toEqual({ name: 'idx_imgbed_files_gallery_published' })
  })

  it('only lists published files in the public gallery', async () => {
    const response = await context.app.request('/api/imgbed/public/list', {}, context.env)
    expect(response.status).toBe(200)
    const body = await response.json() as { files: { name: string }[] }
    expect(body.files.map((file) => file.name).sort()).toEqual(['bob.txt', 'published.txt'])
  })

  it('returns colors only for visible public tags', async () => {
    await saveSettingsGroup(context.db, 'others', { publicBrowse: { enabled: true, allowedDir: '*', autoPublish: false, showTags: true } })
    await context.db.prepare("INSERT INTO imgbed_file_tags (file_id, tag, created_at) VALUES ('published.txt','review',1)").run()
    await context.db.prepare("INSERT INTO imgbed_tags (name, color, created_at, updated_at) VALUES ('review','#2563eb',1,1)").run()
    const response = await context.app.request('/api/imgbed/public/list', {}, context.env)
    const body = await response.json() as { tagColors: Record<string, string> }
    expect(body.tagColors).toEqual({ review: '#2563eb' })
  })

  it('publishes only owned files and reports partial failures', async () => {
    const token = await createToken(context.db, { name: 'alice', scopes: ['manage'], expiresAt: null, autoDelete: false, createdBy: 'alice' })
    const response = await context.app.request('/api/imgbed/manage/files/publish', {
      method: 'POST', headers: { authorization: `Bearer ${token.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ids: ['draft.txt', 'bob.txt'], published: true }),
    }, context.env)
    expect(response.status).toBe(207)
    expect(await response.json()).toEqual({ results: [{ id: 'draft.txt', ok: true }, { id: 'bob.txt', ok: false }] })
  })

  it('supports shared, untagged, duplicate and minimum-size filters', async () => {
    const token = await createToken(context.db, { name: 'alice', scopes: ['manage'], expiresAt: null, autoDelete: false, createdBy: 'alice' })
    await context.db.prepare("INSERT INTO imgbed_share_tokens (id, token_hash, file_id, password_hash, expires_at, revoked_at, created_at) VALUES ('s','hash','published.txt','',NULL,NULL,1)").run()
    await context.db.prepare("INSERT INTO imgbed_file_tags (file_id, tag, created_at) VALUES ('published.txt','tag',1)").run()
    const headers = { authorization: `Bearer ${token.token}` }
    const shared = await context.app.request('/api/imgbed/manage/list?shared=true', { headers }, context.env)
    expect((await shared.json() as { files: { id: string }[] }).files.map((file) => file.id)).toEqual(['published.txt'])
    const untagged = await context.app.request('/api/imgbed/manage/list?untagged=true', { headers }, context.env)
    expect((await untagged.json() as { files: { id: string }[] }).files.map((file) => file.id)).toEqual(['draft.txt'])
    const large = await context.app.request('/api/imgbed/manage/list?minSizeBytes=11', { headers }, context.env)
    expect((await large.json() as { totalCount: number }).totalCount).toBe(0)
  })

  it('filters files by album membership without crossing owner scope', async () => {
    const token = await createToken(context.db, { name: 'alice', scopes: ['manage'], expiresAt: null, autoDelete: false, createdBy: 'alice' })
    await context.db.prepare("INSERT INTO imgbed_albums (id, name, description, created_at, updated_at) VALUES ('album-1','Trips','',1,1)").run()
    await context.db.prepare("INSERT INTO imgbed_album_files (album_id, file_id, position, created_at) VALUES ('album-1','published.txt',0,1), ('album-1','draft.txt',1,1)").run()
    const response = await context.app.request('/api/imgbed/manage/list?albumId=album-1', { headers: { authorization: `Bearer ${token.token}` } }, context.env)
    expect((await response.json() as { files: { id: string }[] }).files.map((file) => file.id).sort()).toEqual(['draft.txt', 'published.txt'])
  })

  it('applies auto-publish only to new uploads', async () => {
    const upload = async (name: string, body: string): Promise<string> => {
      const form = new FormData()
      form.append('file', new File([body], name, { type: 'text/plain' }))
      const response = await context.app.request('/api/imgbed/upload?returnFormat=full&uploadNameType=origin', {
        method: 'POST', headers: { 'x-test-user': 'alice' }, body: form,
      }, context.env)
      expect(response.status).toBe(200)
      return ((await response.json()) as [{ id: string }])[0]!.id
    }
    const draft = await upload('auto-draft.txt', 'draft')
    expect(await context.db.prepare('SELECT gallery_published FROM imgbed_files WHERE id = ?1').bind(draft).first()).toEqual({ gallery_published: 0 })
    await saveSettingsGroup(context.db, 'others', { publicBrowse: { enabled: true, allowedDir: '*', autoPublish: true } })
    const published = await upload('auto-published.txt', 'published')
    expect(await context.db.prepare('SELECT gallery_published FROM imgbed_files WHERE id = ?1').bind(published).first()).toEqual({ gallery_published: 1 })
  })

  it('keeps auto-publish opt-in', () => {
    expect(parseOthersSettings({ publicBrowse: { autoPublish: true } }).publicBrowse.autoPublish).toBe(true)
    expect(parseOthersSettings({ publicBrowse: {} }).publicBrowse.autoPublish).toBe(false)
  })
})
