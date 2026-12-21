// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { emptyPageContent, serializePageContent } from '../src/shared/inknote/parse'
import type { InknotePublicShareResponse } from '../src/shared/inknote/api'
import type { InknoteShare } from '../src/shared/inknote/types'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { inknotePublicRoutes } from '../src/worker/routes/inknote-public'
import { inknoteRoutes } from '../src/worker/routes/inknote'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket, type TestR2Bucket } from './doubles/bindings'

const USER = '0123456789abcdefghjkmnpqrs'
const OTHER = '0123456789abcdefghjkmnpqrt'
const NOTE = '00000000000000000000000001'
const PAGE = '00000000000000000000000002'
const ASSET = '00000000000000000000000003'
const SPARE = '00000000000000000000000004'

let sqlite: DatabaseSync
let env: Env
let bucket: TestR2Bucket
let app: Hono<AppBindings>
let userId: string

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec('PRAGMA journal_mode = OFF')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  bucket = testR2Bucket()
  env = testBindings(makeD1(sqlite), { FILES: bucket })
  userId = USER
  sqlite.prepare(
    `INSERT INTO inknote_notes (
      user_id, id, notebook_id, title, title_key, paper_style, paper_color, paper_spacing,
      page_width, page_height, content_width, content_height, color_tag, pinned, page_count,
      content_bytes, cover_asset_id, rev, created_at, updated_at, deleted_at
    ) VALUES (?, ?, 'notebook', 'Shared', 'shared', 'line', 'white', 'normal',
      816, 1056, 816, 1056, NULL, 0, 1, 0, NULL, 1, 1, 1, NULL)`,
  ).run(USER, NOTE)
  const content = {
    ...emptyPageContent(),
    images: [{ id: 'img', x: 0.1, y: 0.1, w: 0.2, h: 0.2, assetId: ASSET, url: `/api/inknote/assets/${ASSET}`, rot: 0 }],
  }
  sqlite.prepare(
    `INSERT INTO inknote_pages (user_id, id, note_id, position, content, search_text, rev, created_at, updated_at)
     VALUES (?, ?, ?, 0, ?, '', 1, 1, 1)`,
  ).run(USER, PAGE, NOTE, serializePageContent(content))
  for (const assetId of [ASSET, SPARE]) {
    sqlite.prepare(
      `INSERT INTO inknote_assets (user_id, id, note_id, page_id, kind, filename, mime, size, sha256, object_key, width, height, storage, created_at)
       VALUES (?, ?, ?, NULL, 'image', 'shared.png', 'image/png', 3, ?, ?, NULL, NULL, 'r2', 1)`,
    ).run(USER, assetId, NOTE, `hash-${assetId}`, `inknote/${assetId}`)
    await bucket.put(`inknote/${assetId}`, new Uint8Array([1, 2, 3]))
  }
  app = new Hono<AppBindings>()
  app.onError((err, c) => errorResponse(c, err))
  app.use('/api/inknote/notes/*', async (c, next) => {
    c.set('userId', userId)
    await next()
  })
  app.route('/api/inknote/public', inknotePublicRoutes)
  app.route('/api/inknote', inknoteRoutes)
})

async function createShare(role: 'view' | 'edit'): Promise<InknoteShare> {
  const response = await app.request(`/api/inknote/notes/${NOTE}/shares`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ role }),
  }, env)
  expect(response.status).toBe(201)
  return await response.json() as InknoteShare
}

function token(share: InknoteShare): string {
  return share.url!.split('/').at(-1)!
}

describe('Inknote shares', () => {
  it('serves a no-store public projection and enforces view permission', async () => {
    const share = await createShare('view')
    const response = await app.request(`/api/inknote/public/shares/${token(share)}`, {}, env)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const data = await response.json() as InknotePublicShareResponse
    expect(data.share.role).toBe('view')
    expect(data.pages[0]?.content.images[0]?.url).toContain(`/api/inknote/public/shares/${token(share)}/assets/${ASSET}`)

    const write = await app.request(`/api/inknote/public/shares/${token(share)}/pages/${PAGE}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: serializePageContent(data.pages[0]!.content), baseRev: 1 }),
    }, env)
    expect(write.status).toBe(403)
  })

  it('allows token editing with CAS and reports a stale revision', async () => {
    const share = await createShare('edit')
    const read = await app.request(`/api/inknote/public/shares/${token(share)}`, {}, env)
    const data = await read.json() as InknotePublicShareResponse
    const content = {
      ...data.pages[0]!.content,
      images: data.pages[0]!.content.images.map((image) => ({ ...image, url: 'https://example.com/track' })),
      texts: [{
        id: 'text', x: 0.1, y: 0.1, w: 0.5, h: 0.1, text: 'shared edit', fontSize: 26,
        color: '#1e293b', align: 'left' as const, bold: false, italic: false, underline: false, hl: null, lh: 1.3, list: null,
      }],
    }
    const write = await app.request(`/api/inknote/public/shares/${token(share)}/pages/${PAGE}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: serializePageContent(content), baseRev: 1 }),
    }, env)
    expect(write.status).toBe(200)
    expect(await write.json()).toMatchObject({ rev: 2 })
    const ownerRead = await app.request(`/api/inknote/notes/${NOTE}?content=all`, {}, env)
    const ownerData = await ownerRead.json() as { pages: Array<{ content: { images: Array<{ url: string }> } }> }
    expect(JSON.stringify(ownerData)).not.toContain('example.com')

    const stale = await app.request(`/api/inknote/public/shares/${token(share)}/pages/${PAGE}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: serializePageContent(content), baseRev: 1 }),
    }, env)
    expect(stale.status).toBe(409)
  })

  it('revokes immediately and removes the share on note purge', async () => {
    const share = await createShare('view')
    const revoked = await app.request(`/api/inknote/notes/${NOTE}/shares/${share.id}`, { method: 'DELETE' }, env)
    expect(revoked.status).toBe(200)
    expect((await app.request(`/api/inknote/public/shares/${token(share)}`, {}, env)).status).toBe(404)

    const purgedShare = await createShare('edit')
    expect((await app.request(`/api/inknote/notes/${NOTE}`, { method: 'DELETE' }, env)).status).toBe(200)
    expect((await app.request(`/api/inknote/notes/${NOTE}/purge`, { method: 'DELETE' }, env)).status).toBe(200)
    expect((await app.request(`/api/inknote/public/shares/${token(purgedShare)}`, {}, env)).status).toBe(404)
  })

  it('serves only assets referenced by the shared note', async () => {
    const share = await createShare('view')
    const allowed = await app.request(`/api/inknote/public/shares/${token(share)}/assets/${ASSET}`, {}, env)
    expect(allowed.status).toBe(200)
    expect(allowed.headers.get('cache-control')).toBe('no-store')
    expect(new Uint8Array(await allowed.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
    expect((await app.request(`/api/inknote/public/shares/${token(share)}/assets/${SPARE}`, {}, env)).status).toBe(404)
  })

  it('does not let another account manage the share', async () => {
    const share = await createShare('view')
    userId = OTHER
    expect((await app.request(`/api/inknote/notes/${NOTE}/shares`, {}, env)).status).toBe(404)
    expect((await app.request(`/api/inknote/notes/${NOTE}/shares/${share.id}`, { method: 'DELETE' }, env)).status).toBe(404)
  })
})
