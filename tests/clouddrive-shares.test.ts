// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { CLOUDDRIVE_SCHEMA_STATEMENTS } from '../src/worker/clouddrive/schema'
import { createUsersTable } from './doubles/users-table'
import {
  clouddrivePublicRoutes,
  clouddriveRoutes,
} from '../src/worker/clouddrive/routes'
import { clouddriveRawRoutes } from '../src/worker/clouddrive/routes-shares'
import { foldedName } from '../src/shared/clouddrive/model'
import { errorResponse } from '../src/worker/lib/errors'
import { newId } from '../src/worker/lib/id'
import type { AppBindings, Env } from '../src/worker/env'
import { makeD1 } from './doubles/d1-sqlite'
import { createLoginAttemptsTable } from './doubles/login-attempts'
import { testBindings, testR2Bucket, type TestR2Bucket } from './doubles/bindings'

const USER = '0123456789abcdefghjkmnpqrs'
let sqlite: DatabaseSync
let db: D1Database
let r2: TestR2Bucket
let env: Env

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of CLOUDDRIVE_SCHEMA_STATEMENTS) sqlite.exec(statement)
  createUsersTable(sqlite)
  createLoginAttemptsTable(sqlite)
  db = makeD1(sqlite)
  r2 = testR2Bucket()
  env = testBindings(db, { FILES: r2 })
})

function app(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>()
  instance.onError((err, c) => errorResponse(c, err))
  instance.use('*', async (c, next) => {
    c.set('userId', USER)
    c.set('user', {
      id: USER, username: 'tester', login: 'tester', name: 'Tester', avatarUrl: '',
      role: 'owner', createdAt: 1, settingsRaw: '{}',
    })
    await next()
  })
  instance.route('/api/clouddrive', clouddriveRoutes)
  instance.route('/api/public/clouddrive', clouddrivePublicRoutes)
  instance.route('/d', clouddriveRawRoutes)
  return instance
}

async function file(): Promise<string> {
  const id = newId()
  const path = '/notes.txt'
  const key = `CloudDrive/txt/${id}`
  await r2.put(key, new TextEncoder().encode('hello cloud drive'), { httpMetadata: { contentType: 'text/plain' } })
  const now = Date.now()
  await db.prepare(
    `INSERT INTO CloudDrive_files
       (id, user_id, mount_id, parent_id, kind, name, name_folded, name_initials, path,
        category, mime, size, etag, checksum, storage_kind, storage_key, metadata, color,
        starred_at, last_viewed_at, deleted_at, trash_batch, created_at, updated_at, uploaded_at, modified_at)
     VALUES (?1,?2,'primary','','file','notes.txt',?3,'',?4,'txt','text/plain',17,NULL,NULL,'r2',?5,'{}','',NULL,NULL,NULL,NULL,?6,?6,?6,?6)`,
  ).bind(id, USER, foldedName('notes.txt'), path, key, now).run()
  return id
}

async function call(method: string, path: string, body?: unknown, cookie = '', extraHeaders: Record<string, string> = {}): Promise<{ status: number; body: any; headers: Headers }> {
  const headers = new Headers()
  if (body !== undefined) headers.set('content-type', 'application/json')
  if (method !== 'GET' && method !== 'HEAD') headers.set('X-Inkstone-Client', '1')
  if (cookie) headers.set('cookie', cookie)
  for (const [name, value] of Object.entries(extraHeaders)) headers.set(name, value)
  const request = new Request(`http://localhost${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  })
  Object.defineProperty(request, 'cf', { value: {} })
  const response = await app().fetch(request, env)
  const text = await response.text()
  let parsed: any = {}
  try { parsed = text ? JSON.parse(text) : {} } catch { parsed = { text } }
  return { status: response.status, body: parsed, headers: response.headers }
}

describe('cloud drive shares', () => {
  it('honors the folder allow-list policy', async () => {
    const child = await file()
    const folder = newId()
    const now = Date.now()
    await db.prepare(
      `INSERT INTO CloudDrive_files (id,user_id,mount_id,parent_id,kind,name,name_folded,name_initials,path,category,mime,size,etag,checksum,storage_kind,storage_key,metadata,color,starred_at,last_viewed_at,deleted_at,trash_batch,created_at,updated_at,uploaded_at,modified_at)
       VALUES (?1,?2,'primary','','folder','private',?3,'','/private','other','application/octet-stream',0,NULL,NULL,'r2',NULL,'{}','',NULL,NULL,NULL,NULL,?4,?4,?4,?4)`,
    ).bind(folder, USER, foldedName('private'), now).run()
    await db.prepare(`UPDATE CloudDrive_files SET parent_id = ?1, path = '/private/notes.txt' WHERE id = ?2`).bind(folder, child).run()
    const created = await call('POST', '/api/clouddrive/shares', {
      targetKind: 'folder', fileId: folder, path: '/private', allowList: false,
    })
    expect(created.body.share.allowList).toBe(false)
    expect((await call('GET', `/api/public/clouddrive/shares/${created.body.share.slug}/list`)).status).toBe(403)
  })

  it('keeps a file link on its file id after rename and move instead of serving a replacement', async () => {
    const id = await file()
    const slug = (await call('POST', '/api/clouddrive/shares', {
      targetKind: 'file', fileId: id, path: '/notes.txt', allowDownload: true,
    })).body.share.slug as string
    expect((await call('PATCH', `/api/clouddrive/files/${id}`, { name: 'renamed.txt' })).status).toBe(200)
    expect((await db.prepare('SELECT path FROM CloudDrive_shares WHERE slug = ?').bind(slug).first() as { path: string }).path).toBe('/renamed.txt')
    const folder = newId()
    const now = Date.now()
    await db.prepare(
      `INSERT INTO CloudDrive_files (id,user_id,mount_id,parent_id,kind,name,name_folded,name_initials,path,category,mime,size,etag,checksum,storage_kind,storage_key,metadata,color,starred_at,last_viewed_at,deleted_at,trash_batch,created_at,updated_at,uploaded_at,modified_at)
       VALUES (?1,?2,'primary','','folder','docs',?3,'','/docs','other','application/octet-stream',0,NULL,NULL,'r2',NULL,'{}','',NULL,NULL,NULL,NULL,?4,?4,?4,?4)`,
    ).bind(folder, USER, foldedName('docs'), now).run()
    expect((await call('POST', '/api/clouddrive/files/move', { ids: [id], toPath: '/docs' })).status).toBe(200)
    expect((await db.prepare('SELECT path FROM CloudDrive_shares WHERE slug = ?').bind(slug).first() as { path: string }).path).toBe('/docs/renamed.txt')
    await file() // A different object now occupies the link's former path.

    const metadata = await call('GET', `/api/public/clouddrive/shares/${slug}`)
    expect(metadata.status).toBe(200)
    expect(metadata.body).toMatchObject({ name: 'renamed.txt', path: '/' })
    const content = await call('GET', `/api/public/clouddrive/shares/${slug}/content`)
    expect(content.status).toBe(200)
    expect(content.body.text).toBe('hello cloud drive')
  })

  it('resolves a moved folder share from its current root and not an old-path replacement', async () => {
    const folder = newId()
    const child = await file()
    const now = Date.now()
    await db.prepare(
      `INSERT INTO CloudDrive_files (id,user_id,mount_id,parent_id,kind,name,name_folded,name_initials,path,category,mime,size,etag,checksum,storage_kind,storage_key,metadata,color,starred_at,last_viewed_at,deleted_at,trash_batch,created_at,updated_at,uploaded_at,modified_at)
       VALUES (?1,?2,'primary','','folder','docs',?3,'','/docs','other','application/octet-stream',0,NULL,NULL,'r2',NULL,'{}','',NULL,NULL,NULL,NULL,?4,?4,?4,?4)`,
    ).bind(folder, USER, foldedName('docs'), now).run()
    await db.prepare(`UPDATE CloudDrive_files SET parent_id = ?1, path = '/docs/notes.txt' WHERE id = ?2`).bind(folder, child).run()
    const slug = (await call('POST', '/api/clouddrive/shares', {
      targetKind: 'folder', fileId: folder, path: '/docs',
    })).body.share.slug as string
    expect((await call('PATCH', `/api/clouddrive/files/${folder}`, { name: 'archive' })).status).toBe(200)
    const destination = newId()
    await db.prepare(
      `INSERT INTO CloudDrive_files (id,user_id,mount_id,parent_id,kind,name,name_folded,name_initials,path,category,mime,size,etag,checksum,storage_kind,storage_key,metadata,color,starred_at,last_viewed_at,deleted_at,trash_batch,created_at,updated_at,uploaded_at,modified_at)
       VALUES (?1,?2,'primary','','folder','target',?3,'','/target','other','application/octet-stream',0,NULL,NULL,'r2',NULL,'{}','',NULL,NULL,NULL,NULL,?4,?4,?4,?4)`,
    ).bind(destination, USER, foldedName('target'), now).run()
    expect((await call('POST', '/api/clouddrive/files/move', { ids: [folder], toPath: '/target' })).status).toBe(200)
    expect((await db.prepare('SELECT path FROM CloudDrive_shares WHERE slug = ?').bind(slug).first() as { path: string }).path).toBe('/target/archive')
    await call('POST', '/api/clouddrive/folders', { parentPath: '/', name: 'docs' })

    const listed = await call('GET', `/api/public/clouddrive/shares/${slug}/list`)
    expect(listed.status).toBe(200)
    expect(listed.body.entries).toMatchObject([{ name: 'notes.txt', path: '/notes.txt' }])
    const content = await call('GET', `/api/public/clouddrive/shares/${slug}/content?path=%2Fnotes.txt`)
    expect(content.status).toBe(200)
    expect(content.body.text).toBe('hello cloud drive')
  })

  it('applies default and maximum expiry policy on create and patch', async () => {
    const id = await file()
    const before = Date.now()
    const created = await call('POST', '/api/clouddrive/shares', { targetKind: 'file', fileId: id })
    expect(created.status).toBe(200)
    expect(created.body.share.expiresAt).toBeGreaterThanOrEqual(before + 7 * 86_400_000 - 1000)
    expect(created.body.share.expiresAt).toBeLessThanOrEqual(Date.now() + 7 * 86_400_000)
    const slug = created.body.share.slug as string

    expect((await call('POST', '/api/clouddrive/shares', {
      targetKind: 'file', fileId: id, expiresAt: Date.now() - 1,
    })).status).toBe(400)
    expect((await call('POST', '/api/clouddrive/shares', {
      targetKind: 'file', fileId: id, expiresAt: Date.now() + 366 * 86_400_000,
    })).status).toBe(400)
    expect((await call('PATCH', `/api/clouddrive/shares/${slug}`, { expiresAt: Date.now() - 1 })).status).toBe(400)
    expect((await call('PATCH', `/api/clouddrive/shares/${slug}`, {
      expiresAt: Date.now() + 366 * 86_400_000,
    })).status).toBe(400)
    const cleared = await call('PATCH', `/api/clouddrive/shares/${slug}`, { expiresAt: null })
    expect(cleared.status).toBe(200)
    expect(cleared.body.share.expiresAt).toBeGreaterThan(Date.now())
  })

  it('counts a folder listing against maxViews and content bytes against maxDownloads', async () => {
    const folder = newId()
    const child = await file()
    const now = Date.now()
    await db.prepare(
      `INSERT INTO CloudDrive_files (id,user_id,mount_id,parent_id,kind,name,name_folded,name_initials,path,category,mime,size,etag,checksum,storage_kind,storage_key,metadata,color,starred_at,last_viewed_at,deleted_at,trash_batch,created_at,updated_at,uploaded_at,modified_at)
       VALUES (?1,?2,'primary','','folder','budget',?3,'','/budget','other','application/octet-stream',0,NULL,NULL,'r2',NULL,'{}','',NULL,NULL,NULL,NULL,?4,?4,?4,?4)`,
    ).bind(folder, USER, foldedName('budget'), now).run()
    await db.prepare(`UPDATE CloudDrive_files SET parent_id = ?1, path = '/budget/notes.txt' WHERE id = ?2`).bind(folder, child).run()
    const folderSlug = (await call('POST', '/api/clouddrive/shares', {
      targetKind: 'folder', fileId: folder, maxViews: 1,
    })).body.share.slug as string
    expect((await call('GET', `/api/public/clouddrive/shares/${folderSlug}/list`)).status).toBe(200)
    expect((await call('GET', `/api/public/clouddrive/shares/${folderSlug}/list`)).status).toBe(403)
    expect((await call('GET', `/api/public/clouddrive/shares/${folderSlug}`)).status).toBe(403)

    const fileSlug = (await call('POST', '/api/clouddrive/shares', {
      targetKind: 'file', fileId: child, maxDownloads: 1, allowDownload: true,
    })).body.share.slug as string
    expect((await call('GET', `/api/public/clouddrive/shares/${fileSlug}/content`)).status).toBe(200)
    expect((await call('GET', `/api/public/clouddrive/shares/${fileSlug}/download`)).status).toBe(403)
  })

  it('does not spend a download when the stored object is missing', async () => {
    const id = await file()
    const slug = (await call('POST', '/api/clouddrive/shares', {
      targetKind: 'file', fileId: id, maxDownloads: 1, allowDownload: true,
    })).body.share.slug as string
    const row = await db.prepare(`SELECT storage_key FROM CloudDrive_files WHERE id = ?1`).bind(id).first<{ storage_key: string }>()
    await r2.delete(row!.storage_key)
    expect((await call('GET', `/api/public/clouddrive/shares/${slug}/download`)).status).toBe(404)
    const share = await db.prepare(`SELECT downloads FROM CloudDrive_shares WHERE slug = ?1`).bind(slug).first<{ downloads: number }>()
    expect(share?.downloads).toBe(0)
  })

  it('does not spend a download when a distributed part object is missing', async () => {
    const id = await file()
    await db.prepare(`UPDATE CloudDrive_files SET storage_kind = 'distributed', storage_key = NULL WHERE id = ?1`).bind(id).run()
    await db.prepare(
      `INSERT INTO CloudDrive_file_parts (user_id,file_id,part_number,mount_id,storage_key,size,created_at)
       VALUES (?1,?2,1,'primary','missing-part',17,?3)`,
    ).bind(USER, id, Date.now()).run()
    const slug = (await call('POST', '/api/clouddrive/shares', {
      targetKind: 'file', fileId: id, maxDownloads: 1, allowDownload: true,
    })).body.share.slug as string
    expect((await call('GET', `/api/public/clouddrive/shares/${slug}/download`)).status).toBe(404)
    const share = await db.prepare(`SELECT downloads FROM CloudDrive_shares WHERE slug = ?1`).bind(slug).first<{ downloads: number }>()
    expect(share?.downloads).toBe(0)
  })

  it('isolates password cookies by share slug', async () => {
    const first = await file()
    const second = await mediaFile('second.txt', 'text/plain', 'second')
    const firstSlug = (await call('POST', '/api/clouddrive/shares', {
      targetKind: 'file', fileId: first, password: 'password1',
    })).body.share.slug as string
    const secondSlug = (await call('POST', '/api/clouddrive/shares', {
      targetKind: 'file', fileId: second, password: 'password2',
    })).body.share.slug as string
    const firstVerified = await call('POST', `/api/public/clouddrive/shares/${firstSlug}/verify`, { password: 'password1' })
    const secondVerified = await call('POST', `/api/public/clouddrive/shares/${secondSlug}/verify`, { password: 'password2' })
    const cookie = (value: { headers: Headers }) => (value.headers.get('set-cookie') ?? '').split(';')[0]!
    expect(cookie(firstVerified)).toMatch(/^clouddrive_share_[0-9a-f]+=/)
    expect(cookie(secondVerified)).toMatch(/^clouddrive_share_[0-9a-f]+=/)
    expect(cookie(firstVerified)).not.toBe(cookie(secondVerified))
    const cookies = `${cookie(firstVerified)}; ${cookie(secondVerified)}`
    expect((await call('GET', `/api/public/clouddrive/shares/${firstSlug}`, undefined, cookies)).body.locked).toBe(false)
    expect((await call('GET', `/api/public/clouddrive/shares/${secondSlug}`, undefined, cookies)).body.locked).toBe(false)
  })

  it('counts one view and one visit row per visitor per hour', async () => {
    const id = await file()
    const created = await call('POST', '/api/clouddrive/shares', {
      targetKind: 'file', fileId: id, path: '/notes.txt', maxViews: 3,
    })
    expect(created.status).toBe(200)
    const slug = created.body.share.slug as string

    for (let attempt = 0; attempt < 4; attempt++) {
      expect((await call('GET', `/api/public/clouddrive/shares/${slug}`)).status).toBe(200)
    }
    const share = await db.prepare(`SELECT views FROM CloudDrive_shares WHERE slug = ?1`).bind(slug)
      .first<{ views: number }>()
    expect(share?.views).toBe(1)
    const visits = await db.prepare(`SELECT COUNT(*) AS count FROM CloudDrive_share_visits WHERE slug = ?1`).bind(slug)
      .first<{ count: number }>()
    expect(visits?.count).toBe(1)
    // The visitor is stored as a salted digest, never as the address itself.
    const visit = await db.prepare(`SELECT ip_hash FROM CloudDrive_share_visits WHERE slug = ?1`).bind(slug)
      .first<{ ip_hash: string }>()
    expect(visit?.ip_hash).toMatch(/^[0-9a-f]{32}$/)

    // A link that has run out still refuses the same visitor after the dedupe window.
    await db.prepare(`UPDATE CloudDrive_shares SET views = 3 WHERE slug = ?1`).bind(slug).run()
    const refused = await call('GET', `/api/public/clouddrive/shares/${slug}`)
    expect(refused.status).toBe(403)
  })

  it('aggregates a link\'s visits by day for the owner and hides another slug', async () => {
    const id = await file()
    const slug = (await call('POST', '/api/clouddrive/shares', { targetKind: 'file', fileId: id, path: '/notes.txt', allowDownload: true })).body.share.slug as string
    await call('GET', `/api/public/clouddrive/shares/${slug}`)
    const raw = await call('GET', `/api/public/clouddrive/shares/${slug}/download`)
    expect(raw.status).toBe(200)

    const stats = await call('GET', `/api/clouddrive/shares/${slug}/stats`)
    expect(stats.status).toBe(200)
    const today = stats.body.days.find((day: { date: string }) => day.date.match(/^\d{4}-\d{2}-\d{2}$/))
    expect(today).toBeTruthy()
    expect(today.views).toBe(1)
    expect(today.downloads).toBe(1)
    // The download row carries the bytes it served; the view row legitimately carries none.
    expect(today.bytes).toBe(17)
    expect(stats.body.visitors).toBe(1)

    expect((await call('GET', '/api/clouddrive/shares/nosuchslug/stats')).status).toBe(404)
  })

  it('creates a password share, verifies it, serves the file and revokes it', async () => {
    const id = await file()
    const created = await call('POST', '/api/clouddrive/shares', {
      targetKind: 'file', fileId: id, path: '/notes.txt', password: 'password1', allowDownload: true,
    })
    expect(created.status).toBe(200)
    const slug = created.body.share.slug as string
    expect(slug).toHaveLength(20)
    expect(created.body.share.url).toBe(`/d/${slug}`)

    // A locked link answers with the fact that it is locked and nothing else: the name, the owner's own
    // path, the size and the type are all the recipient's business only after the password.
    const meta = await call('GET', `/api/public/clouddrive/shares/${slug}`)
    expect(meta.status).toBe(200)
    expect(meta.body.locked).toBe(true)
    expect(meta.body.name).toBe('')
    expect(meta.body.path).toBe('')
    expect(meta.body.size).toBeNull()
    const lockedViews = await db.prepare(`SELECT views FROM CloudDrive_shares WHERE slug = ?1`).bind(slug)
      .first<{ views: number }>()
    expect(lockedViews?.views).toBe(0)

    const wrong = await call('POST', `/api/public/clouddrive/shares/${slug}/verify`, { password: 'nope' })
    expect(wrong.status).toBe(401)
    const verified = await call('POST', `/api/public/clouddrive/shares/${slug}/verify`, { password: 'password1' })
    expect(verified.status).toBe(200)
    const cookie = (verified.headers.get('set-cookie') ?? '').split(';')[0]!
    expect(cookie).toMatch(/^clouddrive_share_[0-9a-f]+=/)

    const unlocked = await call('GET', `/api/public/clouddrive/shares/${slug}`, undefined, cookie)
    expect(unlocked.body.name).toBe('notes.txt')
    expect(unlocked.body.locked).toBe(false)

    const content = await call('GET', `/api/public/clouddrive/shares/${slug}/content`, undefined, cookie)
    expect(content.status).toBe(200)
    expect(content.body.text).toBe('hello cloud drive')

    const raw = await call('GET', `/d/${slug}/raw`, undefined, cookie)
    expect(raw.status).toBe(200)
    expect(raw.headers.get('content-disposition')).toContain('attachment')

    const revoked = await call('DELETE', `/api/clouddrive/shares/${slug}`)
    expect(revoked.status).toBe(200)
    const gone = await call('GET', `/api/public/clouddrive/shares/${slug}`)
    expect(gone.status).toBe(404)
  })

  it('addresses a folder link relative to the share and refuses to leave it', async () => {
    const folder = newId()
    const child = await file()
    const now = Date.now()
    await db.prepare(
      `INSERT INTO CloudDrive_files (id,user_id,mount_id,parent_id,kind,name,name_folded,name_initials,path,category,mime,size,etag,checksum,storage_kind,storage_key,metadata,color,starred_at,last_viewed_at,deleted_at,trash_batch,created_at,updated_at,uploaded_at,modified_at)
       VALUES (?1,?2,'primary','','folder','docs',?3,'','/docs','other','application/octet-stream',0,NULL,NULL,'r2',NULL,'{}','',NULL,NULL,NULL,NULL,?4,?4,?4,?4)`,
    ).bind(folder, USER, foldedName('docs'), now).run()
    await db.prepare(`UPDATE CloudDrive_files SET parent_id = ?1, path = '/docs/notes.txt' WHERE id = ?2`)
      .bind(folder, child).run()
    const created = await call('POST', '/api/clouddrive/shares', { targetKind: 'folder', fileId: folder, path: '/docs' })
    expect(created.status).toBe(200)
    const slug = created.body.share.slug as string

    const listed = await call('GET', `/api/public/clouddrive/shares/${slug}/list`)
    expect(listed.status).toBe(200)
    // The recipient is handed the share's own address space, never `/docs/notes.txt` from the owner's tree.
    expect(listed.body.path).toBe('/')
    expect(listed.body.entries[0]?.path).toBe('/notes.txt')

    const inside = await call('GET', `/api/public/clouddrive/shares/${slug}/content?path=%2Fnotes.txt`)
    expect(inside.status).toBe(200)
    expect(inside.body.text).toBe('hello cloud drive')

    const escaping = await call('GET', `/api/public/clouddrive/shares/${slug}/content?path=${encodeURIComponent('/../secrets.txt')}`)
    expect(escaping.status).toBe(400)
  })

  it('pages the owner share list with a stable keyset cursor', async () => {
    const id = await file()
    const now = Date.now()
    for (let index = 0; index < 101; index++) {
      const slug = `share-${String(index).padStart(3, '0')}`
      await db.prepare(
        `INSERT INTO CloudDrive_shares
           (slug,user_id,target_kind,file_id,mount_id,path,name,size,mime,password_hash,expires_at,
            max_views,views,max_downloads,downloads,allow_download,allow_list,is_enabled,created_at)
         VALUES (?1,?2,'file',?3,'primary','/notes.txt','notes.txt',17,'text/plain',NULL,NULL,
                 NULL,0,NULL,0,1,1,1,?4)`,
      ).bind(slug, USER, id, now + index).run()
    }

    const first = await call('GET', '/api/clouddrive/shares')
    expect(first.status).toBe(200)
    expect(first.body.shares).toHaveLength(100)
    expect(first.body.shares[0].slug).toBe('share-100')
    expect(typeof first.body.cursor).toBe('string')

    const second = await call('GET', `/api/clouddrive/shares?cursor=${encodeURIComponent(first.body.cursor)}`)
    expect(second.status).toBe(200)
    expect(second.body.shares.map((share: { slug: string }) => share.slug)).toEqual(['share-000'])
    expect(second.body.cursor).toBeNull()
    expect(new Set([...first.body.shares, ...second.body.shares].map((share: { slug: string }) => share.slug)).size).toBe(101)
    expect((await call('GET', '/api/clouddrive/shares?cursor=not-a-cursor')).status).toBe(400)
  })

  it('deduplicates downloads by visitor, file and time window', async () => {
    const folder = newId()
    const first = await file()
    const second = await mediaFile('second.txt', 'text/plain', 'second')
    const now = Date.now()
    await db.prepare(
      `INSERT INTO CloudDrive_files (id,user_id,mount_id,parent_id,kind,name,name_folded,name_initials,path,category,mime,size,etag,checksum,storage_kind,storage_key,metadata,color,starred_at,last_viewed_at,deleted_at,trash_batch,created_at,updated_at,uploaded_at,modified_at)
       VALUES (?1,?2,'primary','','folder','docs',?3,'','/docs','other','application/octet-stream',0,NULL,NULL,'r2',NULL,'{}','',NULL,NULL,NULL,NULL,?4,?4,?4,?4)`,
    ).bind(folder, USER, foldedName('docs'), now).run()
    await db.prepare(`UPDATE CloudDrive_files SET parent_id = ?1, path = '/docs/notes.txt' WHERE id = ?2`).bind(folder, first).run()
    await db.prepare(`UPDATE CloudDrive_files SET parent_id = ?1, path = '/docs/second.txt' WHERE id = ?2`).bind(folder, second).run()
    const slug = (await call('POST', '/api/clouddrive/shares', {
      targetKind: 'folder', fileId: folder, path: '/docs',
    })).body.share.slug as string

    expect((await call('GET', `/api/public/clouddrive/shares/${slug}/download?path=%2Fnotes.txt`)).status).toBe(200)
    expect((await call('GET', `/api/public/clouddrive/shares/${slug}/download?path=%2Fnotes.txt`)).status).toBe(200)
    expect((await call('GET', `/api/public/clouddrive/shares/${slug}/download?path=%2Fsecond.txt`)).status).toBe(200)
    expect((await call('GET', `/api/public/clouddrive/shares/${slug}/download?path=%2Fnotes.txt`, undefined, '', { 'CF-Connecting-IP': '203.0.113.11' })).status).toBe(200)
    let share = await db.prepare(`SELECT downloads FROM CloudDrive_shares WHERE slug = ?1`).bind(slug).first<{ downloads: number }>()
    expect(share?.downloads).toBe(3)

    await db.prepare(
      `UPDATE CloudDrive_share_visits SET at = ?1 WHERE slug = ?2 AND kind = 'download' AND path = ?3 AND ip_hash = (
         SELECT ip_hash FROM CloudDrive_share_visits WHERE slug = ?2 AND kind = 'download' AND path = ?3 ORDER BY at LIMIT 1
       )`,
    ).bind(Date.now() - 2 * 60 * 60 * 1000, slug, '/notes.txt').run()
    expect((await call('GET', `/api/public/clouddrive/shares/${slug}/download?path=%2Fnotes.txt`)).status).toBe(200)
    share = await db.prepare(`SELECT downloads FROM CloudDrive_shares WHERE slug = ?1`).bind(slug).first<{ downloads: number }>()
    expect(share?.downloads).toBe(4)
  })

  it('pages a public folder listing and reports the whole count', async () => {
    const folder = newId()
    const now = Date.now()
    await db.prepare(
      `INSERT INTO CloudDrive_files (id,user_id,mount_id,parent_id,kind,name,name_folded,name_initials,path,category,mime,size,etag,checksum,storage_kind,storage_key,metadata,color,starred_at,last_viewed_at,deleted_at,trash_batch,created_at,updated_at,uploaded_at,modified_at)
       VALUES (?1,?2,'primary','','folder','big',?3,'','/big','other','application/octet-stream',0,NULL,NULL,'r2',NULL,'{}','',NULL,NULL,NULL,NULL,?4,?4,?4,?4)`,
    ).bind(folder, USER, foldedName('big'), now).run()
    for (let index = 0; index < 250; index++) {
      const name = `f${String(index).padStart(3, '0')}.txt`
      await db.prepare(
        `INSERT INTO CloudDrive_files (id,user_id,mount_id,parent_id,kind,name,name_folded,name_initials,path,category,mime,size,etag,checksum,storage_kind,storage_key,metadata,color,starred_at,last_viewed_at,deleted_at,trash_batch,created_at,updated_at,uploaded_at,modified_at)
         VALUES (?1,?2,'primary',?3,'file',?4,?4,'',?5,'txt','text/plain',1,NULL,NULL,'r2',NULL,'{}','',NULL,NULL,NULL,NULL,?6,?6,?6,?6)`,
      ).bind(newId(), USER, folder, name, `/big/${name}`, now).run()
    }
    const slug = (await call('POST', '/api/clouddrive/shares', { targetKind: 'folder', fileId: folder, path: '/big' })).body.share.slug

    const first = await call('GET', `/api/public/clouddrive/shares/${slug}/list`)
    expect(first.body.entries).toHaveLength(200)
    expect(first.body.total).toBe(250)
    expect(typeof first.body.cursor).toBe('string')

    const second = await call('GET', `/api/public/clouddrive/shares/${slug}/list?cursor=${encodeURIComponent(first.body.cursor)}`)
    expect(second.body.entries).toHaveLength(50)
    expect(second.body.cursor).toBeNull()
    // The two pages do not overlap and together they are the folder.
    const names = new Set([...first.body.entries, ...second.body.entries].map((entry: { name: string }) => entry.name))
    expect(names.size).toBe(250)

    const garbage = await call('GET', `/api/public/clouddrive/shares/${slug}/list?cursor=not-a-cursor`)
    expect(garbage.status).toBe(400)
  })

  it('draws a shared pdf in place but still downloads a shared html', async () => {
    const pdf = await mediaFile('report.pdf', 'application/pdf', '%PDF-1.4 body')
    const html = await mediaFile('page.html', 'text/html', '<h1>hi</h1>')
    const pdfSlug = (await call('POST', '/api/clouddrive/shares', { targetKind: 'file', fileId: pdf, path: '/report.pdf' })).body.share.slug
    const htmlSlug = (await call('POST', '/api/clouddrive/shares', { targetKind: 'file', fileId: html, path: '/page.html' })).body.share.slug

    const viewed = await call('GET', `/api/public/clouddrive/shares/${pdfSlug}/content`)
    expect(viewed.status).toBe(200)
    expect(String(viewed.headers.get('content-disposition'))).toMatch(/^inline/)
    const forced = await call('GET', `/d/${pdfSlug}/raw`)
    expect(String(forced.headers.get('content-disposition'))).toMatch(/^attachment/)

    // The one type this route lets through does not widen the rule for anything else.
    const unsafe = await call('GET', `/api/public/clouddrive/shares/${htmlSlug}/content`)
    expect(String(unsafe.headers.get('content-disposition'))).toMatch(/^attachment/)
  })

  it('lets a preview-only link show a pdf it refuses to hand over', async () => {
    const pdf = await mediaFile('view-only.pdf', 'application/pdf', '%PDF-1.4 secret')
    const slug = (await call('POST', '/api/clouddrive/shares', {
      targetKind: 'file', fileId: pdf, path: '/view-only.pdf', allowDownload: false,
    })).body.share.slug
    const preview = await call('GET', `/api/public/clouddrive/shares/${slug}/content`)
    expect(preview.status).toBe(200)
    const download = await call('GET', `/d/${slug}/raw`)
    expect(download.status).toBe(403)
  })

  it('enforces the download count', async () => {
    const id = await file()
    const created = await call('POST', '/api/clouddrive/shares', {
      targetKind: 'file', fileId: id, path: '/notes.txt', maxDownloads: 1, allowDownload: true,
    })
    const slug = created.body.share.slug as string
    const first = await call('GET', `/api/public/clouddrive/shares/${slug}/download`)
    expect(first.status).toBe(200)
    const second = await call('GET', `/api/public/clouddrive/shares/${slug}/download`, undefined, '', { 'CF-Connecting-IP': '203.0.113.10' })
    expect(second.status).toBe(403)
  })

  /** A row and its object, with the media type the share has to reason about. */
  async function mediaFile(name: string, mime: string, content: string): Promise<string> {
    const id = newId()
    const key = `CloudDrive/other/${id}`
    await r2.put(key, new TextEncoder().encode(content), { httpMetadata: { contentType: mime } })
    const now = Date.now()
    await db.prepare(
      `INSERT INTO CloudDrive_files (id,user_id,mount_id,parent_id,kind,name,name_folded,name_initials,path,category,mime,size,etag,checksum,storage_kind,storage_key,metadata,color,starred_at,last_viewed_at,deleted_at,trash_batch,created_at,updated_at,uploaded_at,modified_at)
       VALUES (?1,?2,'primary','','file',?3,?4,'',?5,'other',?6,?7,NULL,NULL,'r2',?8,'{}','',NULL,NULL,NULL,NULL,?9,?9,?9,?9)`,
    ).bind(id, USER, name, foldedName(name), `/${name}`, mime, content.length, key, now).run()
    return id
  }

  it('keeps a preview-only link previewable and refuses the bytes of anything else', async () => {
    const text = await mediaFile('report.txt', 'text/plain', 'private bytes')
    const textSlug = (await call('POST', '/api/clouddrive/shares', {
      targetKind: 'file', fileId: text, path: '/report.txt', allowDownload: false,
    })).body.share.slug as string
    // "No download" cannot stop a viewer saving a picture, but it has to stop the plain file route
    // handing over a document the browser would only have offered to save.
    expect((await call('GET', `/api/public/clouddrive/shares/${textSlug}/content`)).status).toBe(403)
    expect((await call('GET', `/d/${textSlug}/raw`)).status).toBe(403)

    const image = await mediaFile('photo.png', 'image/png', 'png-bytes')
    const imageSlug = (await call('POST', '/api/clouddrive/shares', {
      targetKind: 'file', fileId: image, path: '/photo.png', allowDownload: false,
    })).body.share.slug as string
    const preview = await call('GET', `/api/public/clouddrive/shares/${imageSlug}/content`)
    expect(preview.status).toBe(200)
    expect(preview.headers.get('content-type')).toContain('image/png')
  })

  it('throttles repeated wrong share passwords', async () => {
    const id = await file()
    const slug = (await call('POST', '/api/clouddrive/shares', {
      targetKind: 'file', fileId: id, path: '/notes.txt', password: 'password1',
    })).body.share.slug as string
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect((await call('POST', `/api/public/clouddrive/shares/${slug}/verify`, { password: 'nope' })).status).toBe(401)
    }
    // The right password arrives at a locked budget: the lock is what stops the guessing, not the answer.
    const locked = await call('POST', `/api/public/clouddrive/shares/${slug}/verify`, { password: 'password1' })
    expect(locked.status).toBe(429)
    expect(locked.body.error.code).toBe('too_many_attempts')
  })
})
