// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import type { ExecutionContext } from 'hono'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Memo, MemoListResponse, MemoRelation, MemoTrashPage, MemoVersion } from '../src/shared/memos/types'
import { MEMO_CIPHER_PREFIX, MEMO_CONTENT_MAX_BYTES } from '../src/shared/memos/constants'
import { createApp } from '../src/worker/app'
import type { Env } from '../src/worker/env'
import { hashToken } from '../src/worker/lib/session-store'
import { pruneExpiredMemoTrash } from '../src/worker/memos/trash'
import { testBindings, testR2Bucket, type TestR2Bucket } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const OWNER_ID = 'user-owner'
const OTHER_ID = 'user-other'
const OWNER_TOKEN = 'a'.repeat(64)
const OTHER_TOKEN = 'b'.repeat(64)

const app = createApp()
const pending: Promise<unknown>[] = []
const ctx: ExecutionContext = {
  waitUntil(promise) {
    pending.push(promise)
  },
  passThroughOnException() {},
  props: {},
}

let sqlite: DatabaseSync
let env: Env
let bucket: TestR2Bucket

function insertUser(id: string, username: string): void {
  const now = Date.now()
  sqlite.prepare(
    `INSERT INTO users (id, username, password_hash, login, name, avatar_url, role, settings, created_at, last_seen_at)
     VALUES (?, ?, 'hash', ?, ?, '', 'owner', '{}', ?, ?)`,
  ).run(id, username, username, username, now, now)
}

async function insertSession(token: string, userId: string): Promise<void> {
  const now = Date.now()
  sqlite.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .run(await hashToken(token), userId, now + 3_600_000, now)
}

interface CallOptions {
  session?: string | null
  body?: unknown
}

async function call(method: string, path: string, options: CallOptions = {}): Promise<Response> {
  const token = options.session === undefined ? OWNER_TOKEN : options.session
  const headers: Record<string, string> = {}
  if (token) headers.Cookie = `inkstone_session=${token}`
  if (method !== 'GET') headers['X-Inkstone-Client'] = '1'
  let body: string | undefined
  if (options.body !== undefined && method !== 'GET' && method !== 'HEAD') {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  return app.fetch(new Request(`http://localhost${path}`, { method, headers, body }), env, ctx)
}

async function json<T>(response: Response): Promise<T> {
  return await response.json() as T
}

async function createMemo(body: Record<string, unknown>, session?: string | null): Promise<Memo> {
  const response = await call('POST', '/api/memos', { body, session })
  expect(response.status).toBe(201)
  return json<Memo>(response)
}

async function listMemos(query = '', session?: string | null): Promise<MemoListResponse> {
  const response = await call('GET', `/api/memos${query}`, { session })
  expect(response.status, await response.clone().text()).toBe(200)
  return json<MemoListResponse>(response)
}

function insertAttachmentRow(options: {
  id: string
  userId: string
  memoId?: string | null
  storageKey: string
  thumbnailKey?: string | null
  filename?: string
  mime?: string
}): void {
  const now = Math.floor(Date.now() / 1000)
  sqlite.prepare(
    `INSERT INTO memos_attachments (
       id, user_id, memo_id, filename, mime, size, storage, storage_key, width, height,
       thumbnail_key, media_metadata, motion_group_id, motion_role, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, 4, 'r2', ?, 1, 1, ?, NULL, NULL, NULL, ?, ?)`,
  ).run(
    options.id,
    options.userId,
    options.memoId ?? null,
    options.filename ?? 'file.png',
    options.mime ?? 'image/png',
    options.storageKey,
    options.thumbnailKey ?? null,
    now,
    now,
  )
}

beforeAll(async () => {
  sqlite = new DatabaseSync(':memory:')
  env = testBindings(makeD1(sqlite))
  await app.fetch(new Request('http://localhost/api/health'), env, ctx)
})

beforeEach(async () => {
  sqlite.exec('DELETE FROM memos_items')
  sqlite.exec('DELETE FROM memos_tags')
  sqlite.exec('DELETE FROM memos_relations')
  sqlite.exec('DELETE FROM memos_reactions')
  sqlite.exec('DELETE FROM memos_attachments')
  sqlite.exec('DELETE FROM memos_shares')
  sqlite.exec('DELETE FROM memos_changes')
  sqlite.exec('DELETE FROM memos_versions')
  sqlite.exec('DELETE FROM memos_spaces')
  sqlite.exec('DELETE FROM sessions')
  sqlite.exec('DELETE FROM users')
  insertUser(OWNER_ID, 'owner')
  insertUser(OTHER_ID, 'other')
  await insertSession(OWNER_TOKEN, OWNER_ID)
  await insertSession(OTHER_TOKEN, OTHER_ID)
  pending.length = 0
  bucket = testR2Bucket()
  env = testBindings(env.DB, { FILES: bucket })
})

describe('memo authorization', () => {
  it('refuses every memo endpoint without a session', async () => {
    const id = 'a'.repeat(26)
    const paths: Array<[string, string]> = [
      ['GET', '/api/memos'],
      ['POST', '/api/memos'],
      ['GET', `/api/memos/${id}`],
      ['PATCH', `/api/memos/${id}`],
      ['DELETE', `/api/memos/${id}`],
      ['POST', `/api/memos/${id}/restore`],
      ['GET', `/api/memos/${id}/comments`],
      ['POST', `/api/memos/${id}/comments`],
      ['GET', `/api/memos/${id}/relations`],
      ['PUT', `/api/memos/${id}/relations`],
    ]
    for (const [method, path] of paths) {
      const response = await call(method, path, { session: null, body: {} })
      expect(response.status, `${method} ${path}`).toBe(401)
    }
  })

  it('hides another account memo from reads, writes, comments, and relations', async () => {
    const memo = await createMemo({ content: 'private memo' })
    expect((await listMemos()).items).toHaveLength(1)
    expect((await listMemos('', OTHER_TOKEN)).items).toHaveLength(0)

    const attempts: Array<[string, string, unknown?]> = [
      ['GET', `/api/memos/${memo.id}`],
      ['PATCH', `/api/memos/${memo.id}`, { rev: memo.rev, content: 'stolen' }],
      ['DELETE', `/api/memos/${memo.id}`],
      ['POST', `/api/memos/${memo.id}/restore`],
      ['GET', `/api/memos/${memo.id}/comments`],
      ['POST', `/api/memos/${memo.id}/comments`, { content: 'hello' }],
      ['GET', `/api/memos/${memo.id}/relations`],
      ['PUT', `/api/memos/${memo.id}/relations`, { relatedMemoIds: [] }],
    ]
    for (const [method, path, body] of attempts) {
      const response = await call(method, path, { session: OTHER_TOKEN, body })
      expect(response.status, `${method} ${path}`).toBe(404)
    }
  })
})

describe('memo CRUD', () => {
  it('creates, reads, updates, archives, restores, and deletes a memo', async () => {
    const createdAt = Math.floor(Date.now() / 1000) - 60
    const created = await createMemo({
      content: '# First\n\nBody #work',
      createdAt,
      location: { placeholder: 'Office', latitude: 31.23, longitude: 121.47 },
    })
    expect(created.id).toMatch(/^[0-9a-hjkmnp-tv-z]{26}$/)
    expect(created).toMatchObject({
      content: '# First\n\nBody #work',
      title: 'First',
      snippet: 'Body #work',
      tags: ['work'],
      visibility: 'private',
      state: 'normal',
      pinned: false,
      spaceId: null,
      parentId: null,
      rev: 1,
      createdAt,
      updatedAt: createdAt,
      location: { placeholder: 'Office', latitude: 31.23, longitude: 121.47 },
    })
    expect(created.properties.hasLocation).toBe(true)
    expect(created.properties.hasTaskList).toBe(false)

    const fetched = await call('GET', `/api/memos/${created.id}`)
    expect(fetched.status).toBe(200)
    expect(await json<Memo>(fetched)).toEqual(created)

    const patched = await call('PATCH', `/api/memos/${created.id}`, {
      body: { rev: 1, content: '## Second\n\n- [ ] task #home/kitchen' },
    })
    expect(patched.status).toBe(200)
    const updated = await json<Memo>(patched)
    expect(updated.rev).toBe(2)
    expect(updated.title).toBe('Second')
    expect(updated.tags).toEqual(['home', 'home/kitchen'])
    expect(updated.properties.hasTaskList).toBe(true)
    expect(updated.properties.hasIncompleteTasks).toBe(true)
    expect(updated.updatedAt).toBeGreaterThan(created.updatedAt)

    const conflict = await call('PATCH', `/api/memos/${created.id}`, {
      body: { rev: 1, content: 'stale' },
    })
    expect(conflict.status).toBe(409)
    const current = await json<Memo>(conflict)
    expect(current.rev).toBe(2)
    expect(current.content).toContain('Second')

    const pinned = await call('PATCH', `/api/memos/${created.id}`, {
      body: { rev: 2, pinned: true },
    })
    expect(pinned.status).toBe(200)
    expect((await json<Memo>(pinned)).pinned).toBe(true)

    const archived = await call('PATCH', `/api/memos/${created.id}`, {
      body: { rev: 3, state: 'archived' },
    })
    expect((await json<Memo>(archived)).state).toBe('archived')
    expect((await listMemos()).items).toHaveLength(0)
    expect((await listMemos('?state=archived')).items[0]?.id).toBe(created.id)

    const restored = await call('POST', `/api/memos/${created.id}/restore`)
    expect(restored.status).toBe(200)
    const live = await json<Memo>(restored)
    expect(live.state).toBe('normal')
    expect(live.rev).toBe(5)
    expect((await listMemos()).items).toHaveLength(1)

    const removed = await call('DELETE', `/api/memos/${created.id}`)
    expect(removed.status).toBe(200)
    expect(await json(removed)).toEqual({ ok: true })
    expect((await call('GET', `/api/memos/${created.id}`)).status).toBe(404)
    expect((await listMemos()).items).toHaveLength(0)
  })

  it('rejects unknown visibility, invalid ids, and oversized content', async () => {
    expect((await call('POST', '/api/memos', { body: { content: 'x', visibility: 'space' } })).status).toBe(400)
    expect((await call('POST', '/api/memos', { body: { content: 'x', id: 'nope' } })).status).toBe(400)
    expect((await call('POST', '/api/memos', { body: { content: 'x', spaceId: 'nope' } })).status).toBe(400)
    expect((await call('POST', '/api/memos', { body: { content: 42 } })).status).toBe(400)
    const huge = 'x'.repeat(MEMO_CONTENT_MAX_BYTES + 1)
    expect((await call('POST', '/api/memos', { body: { content: huge } })).status).toBe(413)
    const boundary = await createMemo({ content: 'x'.repeat(MEMO_CONTENT_MAX_BYTES) })
    expect(new TextEncoder().encode(boundary.content).byteLength).toBe(MEMO_CONTENT_MAX_BYTES)
    const storedBytes = sqlite.prepare(
      'SELECT LENGTH(CAST(content AS BLOB)) AS bytes FROM memos_items WHERE id = ?',
    ).get(boundary.id) as { bytes: number }
    expect(storedBytes.bytes).toBe(MEMO_CONTENT_MAX_BYTES)
  })

  it('exposes incremental changes without exposing another account', async () => {
    const created = await createMemo({ content: 'sync me' })
    const response = await call('GET', '/api/memos/changes?since=0')
    expect(response.status).toBe(200)
    const page = await json<{ changes: Array<{ seq: number; kind: string; memoId: string | null }>; nextCursor: number }>(response)
    expect(page.changes).toEqual([expect.objectContaining({ kind: 'memo', memoId: created.id })])
    const after = await call('GET', `/api/memos/changes?since=${page.nextCursor}`)
    expect(await json(after)).toEqual({ changes: [], nextCursor: page.nextCursor })
    expect((await call('GET', '/api/memos/changes?since=0', { session: OTHER_TOKEN })).status).toBe(200)
    expect((await call('GET', '/api/memos/changes?since=-1')).status).toBe(400)
  })

  it('keeps a client supplied id unique across accounts', async () => {
    const id = 'z'.repeat(26)
    await createMemo({ id, content: 'mine' })
    const duplicate = await call('POST', '/api/memos', { body: { id, content: 'again' } })
    expect(duplicate.status).toBe(409)
    const other = await call('POST', '/api/memos', { body: { id, content: 'theirs' }, session: OTHER_TOKEN })
    expect(other.status).toBe(409)
  })

  it('pages with an offset cursor and honours ordering', async () => {
    for (let index = 0; index < 17; index++) {
      await createMemo({
        content: `memo ${index}`,
        createdAt: 1_000 + index,
        updatedAt: 1_000 + index,
      })
    }
    const first = await listMemos()
    expect(first.items).toHaveLength(16)
    expect(first.items[0]?.createdAt).toBe(1_016)
    expect(first.items[15]?.createdAt).toBe(1_001)
    expect(first.nextCursor).not.toBeNull()

    const second = await listMemos(`?cursor=${encodeURIComponent(first.nextCursor!)}`)
    expect(second.items).toHaveLength(1)
    expect(second.items[0]?.createdAt).toBe(1_000)
    expect(second.nextCursor).toBeNull()

    const ascending = await listMemos('?order=asc&limit=2')
    expect(ascending.items.map((memo) => memo.createdAt)).toEqual([1_000, 1_001])

    const updated = await listMemos('?orderBy=updated&order=desc&limit=1')
    expect(updated.items[0]?.createdAt).toBe(1_016)

    const invalidCursor = await call('GET', '/api/memos?cursor=not-base64')
    expect(invalidCursor.status).toBe(400)
  })

  it('keeps pinned memos first until the archive view', async () => {
    const older = await createMemo({ content: 'older', createdAt: 1_000 })
    const newer = await createMemo({ content: 'newer', createdAt: 2_000 })
    await call('PATCH', `/api/memos/${older.id}`, { body: { rev: 1, pinned: true } })
    expect((await listMemos()).items.map((memo) => memo.id)).toEqual([older.id, newer.id])

    await call('PATCH', `/api/memos/${older.id}`, { body: { rev: 2, state: 'archived' } })
    const archived = await listMemos('?state=archived')
    expect(archived.items.map((memo) => memo.id)).toEqual([older.id])
  })

  it('clears a location and applies explicit timestamps', async () => {
    const memo = await createMemo({
      content: 'located',
      createdAt: 1_000,
      location: { placeholder: 'Here', latitude: 1, longitude: 2 },
    })
    const cleared = await call('PATCH', `/api/memos/${memo.id}`, {
      body: { rev: 1, location: null },
    })
    const clearedMemo = await json<Memo>(cleared)
    expect(clearedMemo.location).toBeNull()
    expect(clearedMemo.properties.hasLocation).toBe(false)
    expect(clearedMemo.updatedAt).toBeGreaterThan(memo.updatedAt)

    const stamped = await call('PATCH', `/api/memos/${memo.id}`, {
      body: { rev: 2, createdAt: 500, updatedAt: 750 },
    })
    const stampedMemo = await json<Memo>(stamped)
    expect(stampedMemo.createdAt).toBe(500)
    expect(stampedMemo.updatedAt).toBe(750)
  })

  it('moves a memo to trash, revokes shares, and restores its recoverable data', async () => {
    const memo = await createMemo({ content: '#keep reaction' })
    sqlite.prepare('INSERT INTO memos_reactions (id, user_id, memo_id, type, created_at) VALUES (?, ?, ?, ?, ?)')
      .run('r'.repeat(26), OWNER_ID, memo.id, '👍', 1_000)
    sqlite.prepare(
      'INSERT INTO memos_shares (id, user_id, memo_id, token_hash, expires_at, created_at, revoked_at) VALUES (?, ?, ?, ?, NULL, ?, NULL)',
    ).run('s'.repeat(26), OWNER_ID, memo.id, 'token-hash', 1_000)

    expect((await call('DELETE', `/api/memos/${memo.id}`)).status).toBe(200)
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM memos_tags').get()).toEqual({ count: 1 })
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM memos_reactions').get()).toEqual({ count: 1 })
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM memos_shares').get()).toEqual({ count: 0 })
    expect(sqlite.prepare('SELECT deleted_at FROM memos_items WHERE id = ?').get(memo.id)).not.toEqual({ deleted_at: null })
    expect((await call('GET', `/api/memos/${memo.id}`)).status).toBe(404)
    expect((await listMemos()).items).toEqual([])
    const trash = await json<{ items: Array<{ id: string }> }>(await call('GET', '/api/memos/trash'))
    expect(trash.items.map((entry) => entry.id)).toEqual([memo.id])

    expect((await call('POST', `/api/memos/${memo.id}/restore`)).status).toBe(200)
    expect((await call('GET', `/api/memos/${memo.id}`)).status).toBe(200)
    expect((await json<MemoTrashPage>(await call('GET', '/api/memos/trash'))).items).toEqual([])

    expect((await call('DELETE', `/api/memos/${memo.id}?purge=1`)).status).toBe(200)
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM memos_tags').get()).toEqual({ count: 0 })
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM memos_reactions').get()).toEqual({ count: 0 })
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM memos_items').get()).toEqual({ count: 0 })
  })

  it('permanently prunes expired trash and its attachment objects', async () => {
    const attachmentId = 't'.repeat(26)
    insertAttachmentRow({ id: attachmentId, userId: OWNER_ID, storageKey: 'memos/expired' })
    bucket.objects.set('memos/expired', new Uint8Array([1]))
    const memo = await createMemo({ content: 'expired', attachmentIds: [attachmentId] })
    expect((await call('DELETE', `/api/memos/${memo.id}`)).status).toBe(200)
    sqlite.prepare('UPDATE memos_items SET deleted_at = 1 WHERE id = ?').run(memo.id)

    await expect(pruneExpiredMemoTrash(env, Math.floor(Date.now() / 1000))).resolves.toBe(1)
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM memos_items').get()).toEqual({ count: 0 })
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM memos_attachments').get()).toEqual({ count: 0 })
    expect(bucket.objects.has('memos/expired')).toBe(false)
  })

  it('snapshots text changes and restores an earlier version without losing the current one', async () => {
    const memo = await createMemo({ content: 'first version' })
    expect((await call('PATCH', `/api/memos/${memo.id}`, { body: { rev: 1, content: 'second version' } })).status).toBe(200)
    const history = await json<{ versions: MemoVersion[] }>(await call('GET', `/api/memos/${memo.id}/versions`))
    expect(history.versions).toHaveLength(1)
    expect(history.versions[0]).toMatchObject({ rev: 1, preview: 'first version' })
    const restored = await call('POST', `/api/memos/${memo.id}/versions/${history.versions[0]!.id}/restore`)
    expect(restored.status, await restored.clone().text()).toBe(200)
    expect((await json<Memo>(restored)).content).toBe('first version')
    const nextHistory = await json<{ versions: MemoVersion[] }>(await call('GET', `/api/memos/${memo.id}/versions`))
    expect(nextHistory.versions.some((version) => version.preview === 'second version')).toBe(true)
  })
})

describe('memo batch operations', () => {
  it('archives, restores, tags, moves, and trashes selected memos', async () => {
    const first = await createMemo({ content: 'first' })
    const second = await createMemo({ content: 'second' })
    const ids = [first.id, second.id]
    const archive = await call('POST', '/api/memos/batch', { body: { ids, action: 'archive' } })
    expect(archive.status).toBe(200)
    expect(await json<{ updated: number; failed: number }>(archive)).toEqual({ updated: 2, failed: 0 })
    expect((await listMemos()).items).toEqual([])
    expect((await listMemos('?state=archived')).items).toHaveLength(2)

    expect((await call('POST', '/api/memos/batch', { body: { ids, action: 'restore' } })).status).toBe(200)
    expect((await listMemos()).items).toHaveLength(2)
    expect((await call('POST', '/api/memos/batch', { body: { ids, action: 'tag', tag: 'bulk' } })).status).toBe(200)
    expect((await listMemos()).items.every((memo) => memo.tags.includes('bulk'))).toBe(true)
    expect((await call('POST', '/api/memos/batch', { body: { ids, action: 'move', spaceId: null } })).status).toBe(200)

    expect((await call('POST', '/api/memos/batch', { body: { ids, action: 'trash' } })).status).toBe(200)
    expect((await call('GET', `/api/memos/${first.id}`)).status).toBe(404)
    expect((await call('GET', `/api/memos/${second.id}`)).status).toBe(404)
    expect((await call('POST', '/api/memos/batch', { body: { ids: [], action: 'archive' } })).status).toBe(400)
    expect((await call('POST', '/api/memos/batch', { body: { ids, action: 'unknown' } })).status).toBe(400)
  })
})

describe('memo capture', () => {
  it('captures titled text and a URL through the session endpoint', async () => {
    const response = await call('POST', '/api/memos/capture', {
      body: { title: 'Capture', content: 'Shared body', url: 'https://example.com/item', visibility: 'public' },
    })
    expect(response.status).toBe(201)
    const memo = await json<Memo>(response)
    expect(memo.content).toBe('# Capture\n\nShared body\n\nhttps://example.com/item')
    expect(memo.visibility).toBe('public')
    expect((await call('POST', '/api/memos/capture', { body: { url: 'file:///etc/passwd' } })).status).toBe(400)
    expect((await call('POST', '/api/memos/capture', { body: {} })).status).toBe(400)
  })
})

describe('memo review', () => {
  it('returns today memos first and fills the daily queue with older notes', async () => {
    const now = Math.floor(Date.now() / 1000)
    const today = await createMemo({ content: 'today', createdAt: now })
    const older = await createMemo({ content: 'older', createdAt: now - 10 * 86_400 })
    const response = await call('GET', '/api/memos/review?mode=daily&tz=UTC')
    expect(response.status).toBe(200)
    const body = await json<{ items: Memo[]; todayCount: number; date: string }>(response)
    expect(body.todayCount).toBe(1)
    expect(body.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(body.items.map((memo) => memo.id)).toEqual([today.id, older.id])
    expect((await call('GET', '/api/memos/review?mode=invalid')).status).toBe(400)
  })

  it('keeps todayCount beyond the requested page limit', async () => {
    const dayStart = Math.floor(Date.now() / 86_400_000) * 86_400
    const first = await createMemo({ content: 'first today', createdAt: dayStart + 3600 })
    await createMemo({ content: 'second today', createdAt: dayStart + 7200 })
    const response = await call('GET', '/api/memos/review?mode=daily&tz=UTC&limit=1')
    expect(response.status).toBe(200)
    const body = await json<{ items: Memo[]; todayCount: number }>(response)
    expect(body.items).toHaveLength(1)
    expect(body.items[0]?.id).toBe(first.id)
    expect(body.todayCount).toBe(2)
  })

  it('finds related memos through shared tags and direct relations only', async () => {
    const source = await createMemo({ content: 'source #work' })
    const shared = await createMemo({ content: 'shared #work/child' })
    const linked = await createMemo({ content: 'linked' })
    const unrelated = await createMemo({ content: 'unrelated #other' })
    expect((await call('PUT', `/api/memos/${source.id}/relations`, { body: { relatedMemoIds: [linked.id] } })).status).toBe(200)
    const response = await call('GET', `/api/memos/review/related/${source.id}`)
    expect(response.status).toBe(200)
    const body = await json<MemoListResponse>(response)
    expect(body.items.map((memo) => memo.id).sort()).toEqual([shared.id, linked.id].sort())
    expect(body.items.some((memo) => memo.id === unrelated.id)).toBe(false)
  })
})

describe('memo tag governance', () => {
  it('renames a tag subtree in plaintext while leaving code spans untouched', async () => {
    const memo = await createMemo({ content: '#work/old and #other `#work/old`' })
    const response = await call('POST', '/api/memos/tags/rewrite', {
      body: { from: 'work', to: 'area', action: 'rename' },
    })
    expect(response.status).toBe(200)
    expect(await json<{ updated: number }>(response)).toEqual({ updated: 1, encryptedSkipped: 0, deleted: 0 })
    const updated = await json<Memo>(await call('GET', `/api/memos/${memo.id}`))
    expect(updated.content).toBe('#area/old and #other `#work/old`')
    expect(updated.tags).toEqual(['area', 'area/old', 'other'])
    const history = await json<{ versions: MemoVersion[] }>(await call('GET', `/api/memos/${memo.id}/versions`))
    expect(history.versions[0]?.preview).toContain('#work/old')
  })

  it('detaches a tag without deleting its memos', async () => {
    const memo = await createMemo({ content: 'keep #work/old' })
    const response = await call('POST', '/api/memos/tags/rewrite', {
      body: { from: 'work', action: 'detach' },
    })
    expect(response.status).toBe(200)
    const updated = await json<Memo>(await call('GET', `/api/memos/${memo.id}`))
    expect(updated.content).toBe('keep ')
    expect(updated.tags).toEqual([])
  })

  it('moves matching memos to trash and updates sealed structural tags honestly', async () => {
    const plain = await createMemo({ content: 'delete #work' })
    const ciphertext = `${MEMO_CIPHER_PREFIX}c2FsdA==:bm9uY2U=:Y2lwaGVydGV4dA==`
    const sealed = await createMemo({ content: '', encrypted: true, contentCipher: ciphertext, tags: ['work'] })
    const renamed = await call('POST', '/api/memos/tags/rewrite', {
      body: { from: 'work', to: 'area', action: 'rename' },
    })
    expect(renamed.status).toBe(200)
    expect(await json<{ updated: number; encryptedSkipped: number }>(renamed)).toEqual({ updated: 2, encryptedSkipped: 1, deleted: 0 })
    expect((await json<Memo>(await call('GET', `/api/memos/${sealed.id}`))).contentCipher).toBe(ciphertext)
    expect((await json<Memo>(await call('GET', `/api/memos/${sealed.id}`))).tags).toEqual(['area'])

    const deleted = await call('POST', '/api/memos/tags/rewrite', {
      body: { from: 'area', action: 'delete' },
    })
    expect(deleted.status).toBe(200)
    expect(await json<{ deleted: number }>(deleted)).toEqual({ updated: 0, encryptedSkipped: 0, deleted: 2 })
    expect((await call('GET', `/api/memos/${plain.id}`)).status).toBe(404)
    expect((await call('GET', `/api/memos/${sealed.id}`)).status).toBe(404)
  })
})

describe('memo derivation', () => {
  it('tracks source and word count through create, patch, and filtering', async () => {
    const memo = await createMemo({ content: 'one two three', source: 'api' })
    expect(memo.source).toBe('api')
    expect(memo.wordCount).toBe(3)
    expect((await listMemos(`?filter=${encodeURIComponent('source == "api"')}`)).items.map((entry) => entry.id)).toEqual([memo.id])
    const response = await call('PATCH', `/api/memos/${memo.id}`, {
      body: { rev: 1, content: 'four five', source: 'share' },
    })
    expect(response.status).toBe(200)
    expect(await json<Memo>(response)).toMatchObject({ source: 'share', wordCount: 2 })
  })

  it('persists tags, properties, and the title from the content', async () => {
    const content = [
      '# Release notes',
      '',
      'Read [the docs](https://example.com/#frag) and #产品/路线图.',
      '',
      '- [x] shipped',
      '- [ ] pending',
      '',
      '`inline #ignored`',
      '',
      '```js',
      '#also-ignored',
      '```',
    ].join('\n')
    const memo = await createMemo({ content })
    expect(memo.title).toBe('Release notes')
    expect(memo.tags).toEqual(['产品', '产品/路线图'])
    expect(memo.properties).toEqual({
      hasLink: true,
      hasCode: true,
      hasTaskList: true,
      hasIncompleteTasks: true,
      hasLocation: false,
    })
  })
})

describe('memo filters', () => {
  it('applies tag, pinned, content, and date expressions', async () => {
    const work = await createMemo({ content: 'TODO review #work', createdAt: 2_000 })
    const personal = await createMemo({ content: 'groceries #personal', createdAt: 3_000 })
    await call('PATCH', `/api/memos/${work.id}`, { body: { rev: 1, pinned: true } })

    const byTag = await listMemos(`?filter=${encodeURIComponent('tag in ["work"]')}`)
    expect(byTag.items.map((memo) => memo.id)).toEqual([work.id])

    // The sidebar tag chip compiles to `"tag" in tags`; a regression here used to answer 400.
    const byTagMembership = await listMemos(`?filter=${encodeURIComponent('"work" in tags')}`)
    expect(byTagMembership.items.map((memo) => memo.id)).toEqual([work.id])

    const byPinned = await listMemos(`?filter=${encodeURIComponent('pinned == true')}`)
    expect(byPinned.items.map((memo) => memo.id)).toEqual([work.id])

    const byContent = await listMemos(`?filter=${encodeURIComponent('content.contains("TODO")')}`)
    expect(byContent.items.map((memo) => memo.id)).toEqual([work.id])

    const byDate = await listMemos(`?filter=${encodeURIComponent('created_ts >= timestamp("1970-01-01T00:41:40Z")')}`)
    expect(byDate.items.map((memo) => memo.id)).toEqual([personal.id])

    const byVisibility = await listMemos(`?filter=${encodeURIComponent('visibility == "PRIVATE"')}`)
    expect(byVisibility.items).toHaveLength(2)

    const byHour = await listMemos(
      `?tz=Asia/Shanghai&filter=${encodeURIComponent('created_ts.getHours() == 8')}`,
    )
    expect(byHour.items).toHaveLength(2)
  })

  it('rejects invalid expressions and time zones with the parser position', async () => {
    const response = await call('GET', `/api/memos?filter=${encodeURIComponent('tag in [')}`)
    expect(response.status).toBe(400)
    expect((await json<{ error: { message: string } }>(response)).error.message).toMatch(/Invalid filter/)
    expect((await call('GET', '/api/memos?tz=Mars/Olympus')).status).toBe(400)
  })

  it('keeps trigram search in sync through updates and deletes', async () => {
    const memo = await createMemo({ content: 'Unique Coffee Note' })
    expect((await listMemos(`?filter=${encodeURIComponent('content.contains("ffee")')}`)).items.map((entry) => entry.id))
      .toEqual([memo.id])
    expect((await call('PATCH', `/api/memos/${memo.id}`, { body: { rev: 1, content: 'Tea only' } })).status).toBe(200)
    expect((await listMemos(`?filter=${encodeURIComponent('content.contains("ffee")')}`)).items).toEqual([])
    expect((await listMemos(`?filter=${encodeURIComponent('content.contains("Tea")')}`)).items.map((entry) => entry.id))
      .toEqual([memo.id])
    expect((await call('DELETE', `/api/memos/${memo.id}?purge=1`)).status).toBe(200)
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM memos_fts WHERE id = ?').get(memo.id)).toEqual({ count: 0 })
  })

  it('paginates filtered results', async () => {
    for (let index = 0; index < 3; index++) {
      await createMemo({ content: `entry ${index} #shared`, createdAt: 1_000 + index })
    }
    const first = await listMemos(`?limit=2&filter=${encodeURIComponent('tag in ["shared"]')}`)
    expect(first.items).toHaveLength(2)
    expect(first.nextCursor).not.toBeNull()
    const second = await listMemos(
      `?limit=2&cursor=${encodeURIComponent(first.nextCursor!)}&filter=${encodeURIComponent('tag in ["shared"]')}`,
    )
    expect(second.items).toHaveLength(1)
    expect(second.nextCursor).toBeNull()
  })

  it('resumes evaluator filters after the last scanned row without repeating matches', async () => {
    sqlite.prepare(
      `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 1500)
       INSERT INTO memos_items (id, user_id, content, created_at, updated_at)
       SELECT 'r' || printf('%025d', n), ?, CASE WHEN n IN (1, 1401) THEN 'match ' || n ELSE 'entry' END, n, n FROM seq`,
    ).run(OWNER_ID)
    const filter = encodeURIComponent('content.matches("^match")')
    const first = await listMemos(`?limit=1&order=asc&filter=${filter}`)
    expect(first.items.map((memo) => memo.content)).toEqual(['match 1'])
    expect(first.nextCursor).not.toBeNull()
    const second = await listMemos(`?limit=1&order=asc&cursor=${encodeURIComponent(first.nextCursor!)}&filter=${filter}`)
    expect(second.items.map((memo) => memo.content)).toEqual(['match 1401'])
    expect(second.nextCursor, JSON.stringify(second)).toBeNull()
  })

  it('fails explicitly when an evaluator filter exceeds its scan budget without a match', async () => {
    sqlite.prepare(
      `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 2001)
       INSERT INTO memos_items (id, user_id, content, created_at, updated_at)
       SELECT 's' || printf('%025d', n), ?, 'entry', n, n FROM seq`,
    ).run(OWNER_ID)
    const response = await call('GET', `/api/memos?filter=${encodeURIComponent('content.matches("^missing")')}`)
    expect(response.status).toBe(400)
    expect((await response.json() as { error: { message: string } }).error.message).toContain('1568')
  })

  it('pages a filter over a large account instead of refusing it', async () => {
    sqlite.prepare(
      `WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 20001)
       INSERT INTO memos_items (id, user_id, content, created_at, updated_at)
       SELECT 'x' || printf('%025d', n), ?, '', 1000, 1000 FROM seq`,
    ).run(OWNER_ID)
    const response = await call('GET', `/api/memos?filter=${encodeURIComponent('pinned == false')}`)
    expect(response.status).toBe(200)
    const page = await json<{ items: unknown[], nextCursor: string | null }>(response)
    expect(page.items).toHaveLength(16)
    expect(page.nextCursor).not.toBeNull()
  })
})

describe('memo attachments', () => {
  it('binds explicit and content referenced attachments', async () => {
    const referenced = 'a'.repeat(26)
    const explicit = 'b'.repeat(26)
    insertAttachmentRow({ id: referenced, userId: OWNER_ID, storageKey: 'memos/referenced' })
    insertAttachmentRow({ id: explicit, userId: OWNER_ID, storageKey: 'memos/explicit' })

    const memo = await createMemo({
      content: `![image](/api/memos/files/${referenced})`,
      attachmentIds: [explicit],
    })
    expect(memo.attachments.map((attachment) => attachment.id).sort()).toEqual([referenced, explicit].sort())
    expect(memo.attachments[0]?.url).toBe(`/api/memos/files/${memo.attachments[0]?.id}`)
    const bound = sqlite.prepare('SELECT memo_id FROM memos_attachments WHERE id = ?').get(explicit) as {
      memo_id: string | null
    }
    expect(bound.memo_id).toBe(memo.id)
  })

  it('refuses attachments owned by another account or by another memo', async () => {
    const foreign = 'c'.repeat(26)
    const source = await createMemo({ content: 'source' })
    const taken = 'd'.repeat(26)
    insertAttachmentRow({ id: foreign, userId: OTHER_ID, storageKey: 'memos/foreign' })
    insertAttachmentRow({ id: taken, userId: OWNER_ID, memoId: source.id, storageKey: 'memos/taken' })

    const foreignResponse = await call('POST', '/api/memos', { body: { content: 'x', attachmentIds: [foreign] } })
    expect(foreignResponse.status).toBe(400)
    const takenResponse = await call('POST', '/api/memos', { body: { content: 'x', attachmentIds: [taken] } })
    expect(takenResponse.status).toBe(400)
    const unknownReference = await call('POST', '/api/memos', {
      body: { content: `![x](/api/memos/files/${'e'.repeat(26)})` },
    })
    expect(unknownReference.status).toBe(400)
  })

  it('filters memos by image and audio attachments', async () => {
    const imageId = 'k'.repeat(26)
    const heicId = 'n'.repeat(26)
    const audioId = 'm'.repeat(26)
    insertAttachmentRow({ id: imageId, userId: OWNER_ID, storageKey: 'memos/image' })
    insertAttachmentRow({
      id: heicId,
      userId: OWNER_ID,
      storageKey: 'memos/heic',
      filename: 'photo.HEIC',
      mime: 'application/octet-stream',
    })
    insertAttachmentRow({ id: audioId, userId: OWNER_ID, storageKey: 'memos/audio' })
    sqlite.prepare('UPDATE memos_attachments SET mime = ? WHERE id = ?').run('audio/mpeg', audioId)
    const imageMemo = await createMemo({ content: 'image', attachmentIds: [imageId] })
    const heicMemo = await createMemo({ content: 'heic', attachmentIds: [heicId] })
    const audioMemo = await createMemo({ content: 'audio', attachmentIds: [audioId] })
    expect((await listMemos(`?filter=${encodeURIComponent('has_image')}`)).items.map((memo) => memo.id).sort())
      .toEqual([imageMemo.id, heicMemo.id].sort())
    expect((await listMemos(`?filter=${encodeURIComponent('has_audio')}`)).items.map((memo) => memo.id)).toEqual([audioMemo.id])
  })

  it('does not let concurrent creates silently lose an attachment binding', async () => {
    const attachmentId = 'h'.repeat(26)
    insertAttachmentRow({ id: attachmentId, userId: OWNER_ID, storageKey: 'memos/shared' })
    const responses = await Promise.all([
      call('POST', '/api/memos', { body: { content: 'first', attachmentIds: [attachmentId] } }),
      call('POST', '/api/memos', { body: { content: 'second', attachmentIds: [attachmentId] } }),
    ])
    expect(responses.map((response) => response.status).sort()).toEqual([201, 400])
    const bound = sqlite.prepare('SELECT COUNT(*) AS count FROM memos_attachments WHERE id = ? AND memo_id IS NOT NULL')
      .get(attachmentId) as { count: number }
    expect(bound.count).toBe(1)
  })

  it('persists attachment order through patch and read-back', async () => {
    const first = 'q'.repeat(26)
    const second = 'r'.repeat(26)
    insertAttachmentRow({ id: first, userId: OWNER_ID, storageKey: 'memos/order-first' })
    insertAttachmentRow({ id: second, userId: OWNER_ID, storageKey: 'memos/order-second' })
    const memo = await createMemo({ content: 'ordered', attachmentIds: [first, second] })
    expect(memo.attachments.map((attachment) => attachment.id)).toEqual([first, second])
    const response = await call('PATCH', `/api/memos/${memo.id}`, {
      body: { rev: 1, attachmentIds: [second, first] },
    })
    expect(response.status).toBe(200)
    expect((await json<Memo>(response)).attachments.map((attachment) => attachment.id)).toEqual([second, first])
    expect((await json<Memo>(await call('GET', `/api/memos/${memo.id}`))).attachments.map((attachment) => attachment.id)).toEqual([second, first])
  })

  it('replaces bindings on patch and removes objects with the memo', async () => {
    const first = 'f'.repeat(26)
    const second = 'g'.repeat(26)
    insertAttachmentRow({ id: first, userId: OWNER_ID, storageKey: 'memos/first' })
    insertAttachmentRow({ id: second, userId: OWNER_ID, storageKey: 'memos/second' })
    bucket.objects.set('memos/first', new Uint8Array([1]))
    bucket.objects.set('memos/second', new Uint8Array([2]))

    const memo = await createMemo({ content: 'attachments', attachmentIds: [first] })
    expect(memo.attachments.map((attachment) => attachment.id)).toEqual([first])

    const replaced = await call('PATCH', `/api/memos/${memo.id}`, {
      body: { rev: 1, attachmentIds: [second] },
    })
    expect(replaced.status).toBe(200)
    expect((await json<Memo>(replaced)).attachments.map((attachment) => attachment.id)).toEqual([second])

    const unbound = await call('PATCH', `/api/memos/${memo.id}`, {
      body: { rev: 2, attachmentIds: [] },
    })
    expect((await json<Memo>(unbound)).attachments).toEqual([])
    await call('PATCH', `/api/memos/${memo.id}`, { body: { rev: 3, attachmentIds: [first] } })

    const removed = await call('DELETE', `/api/memos/${memo.id}`)
    expect(removed.status).toBe(200)
    await Promise.all(pending)
    expect(bucket.objects.has('memos/first')).toBe(true)
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM memos_attachments WHERE memo_id IS NOT NULL').get())
      .toEqual({ count: 1 })

    expect((await call('DELETE', `/api/memos/${memo.id}?purge=1`)).status).toBe(200)
    await Promise.all(pending)
    expect(bucket.objects.has('memos/first')).toBe(false)
    expect(bucket.objects.has('memos/second')).toBe(true)
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM memos_attachments WHERE memo_id IS NOT NULL').get())
      .toEqual({ count: 0 })
  })
})

describe('memo relations', () => {
  it('replaces outgoing relations and reports incoming snippets', async () => {
    const source = await createMemo({ content: '# Source\n\nsource body' })
    const target = await createMemo({ content: '# Target\n\ntarget body' })

    const replaced = await call('PUT', `/api/memos/${source.id}/relations`, {
      body: { relatedMemoIds: [target.id, target.id, source.id] },
    })
    expect(replaced.status).toBe(200)
    const pair = await json<{ outgoing: MemoRelation[]; incoming: MemoRelation[] }>(replaced)
    expect(pair.outgoing).toHaveLength(1)
    expect(pair.outgoing[0]).toMatchObject({
      memoId: source.id,
      relatedMemoId: target.id,
      relatedSnippet: 'target body',
    })
    expect(pair.incoming).toEqual([])

    const incoming = await call('GET', `/api/memos/${target.id}/relations`)
    const reverse = await json<{ outgoing: MemoRelation[]; incoming: MemoRelation[] }>(incoming)
    expect(reverse.outgoing).toEqual([])
    expect(reverse.incoming).toHaveLength(1)
    expect(reverse.incoming[0]).toMatchObject({
      memoId: source.id,
      relatedMemoId: target.id,
      relatedSnippet: 'source body',
    })

    const hydrated = await json<Memo>(await call('GET', `/api/memos/${source.id}`))
    expect(hydrated.relations).toHaveLength(1)

    await call('DELETE', `/api/memos/${target.id}`)
    const cleared = await call('GET', `/api/memos/${source.id}/relations`)
    expect(await json(cleared)).toEqual({ outgoing: [], incoming: [] })
  })

  it('rejects relations to missing or foreign memos', async () => {
    const memo = await createMemo({ content: 'root' })
    const missing = await call('PUT', `/api/memos/${memo.id}/relations`, {
      body: { relatedMemoIds: ['h'.repeat(26)] },
    })
    expect(missing.status).toBe(400)

    const foreignResponse = await call('POST', '/api/memos', { body: { content: 'theirs' }, session: OTHER_TOKEN })
    const foreign = await json<Memo>(foreignResponse)
    const refused = await call('PUT', `/api/memos/${memo.id}/relations`, {
      body: { relatedMemoIds: [foreign.id] },
    })
    expect(refused.status).toBe(400)
  })

  it('replaces relations through a rev guarded patch', async () => {
    const first = await createMemo({ content: 'first' })
    const second = await createMemo({ content: 'second' })
    const third = await createMemo({ content: 'third' })

    const initial = await call('PATCH', `/api/memos/${first.id}`, {
      body: { rev: 1, relatedMemoIds: [second.id, second.id, first.id] },
    })
    expect((await json<Memo>(initial)).relations.map((relation) => relation.relatedMemoId)).toEqual([second.id])

    const replaced = await call('PATCH', `/api/memos/${first.id}`, {
      body: { rev: 2, relatedMemoIds: [third.id] },
    })
    expect((await json<Memo>(replaced)).relations.map((relation) => relation.relatedMemoId)).toEqual([third.id])
  })
})

describe('memo spaces', () => {
  it('moves, unfiles, and validates space ownership', async () => {
    const first = await json<{ id: string }>(await call('POST', '/api/memos/spaces', { body: { title: 'First' } }))
    const second = await json<{ id: string }>(await call('POST', '/api/memos/spaces', { body: { title: 'Second' } }))
    const foreignSpace = await json<{ id: string }>(
      await call('POST', '/api/memos/spaces', { body: { title: 'Other' }, session: OTHER_TOKEN }),
    )

    const memo = await createMemo({ content: 'filed', spaceId: first.id })
    expect(memo.spaceId).toBe(first.id)

    const moved = await call('PATCH', `/api/memos/${memo.id}`, { body: { rev: 1, spaceId: second.id } })
    expect((await json<Memo>(moved)).spaceId).toBe(second.id)

    const unfiled = await call('PATCH', `/api/memos/${memo.id}`, { body: { rev: 2, spaceId: null } })
    expect((await json<Memo>(unfiled)).spaceId).toBeNull()

    const foreign = await call('POST', '/api/memos', { body: { content: 'x', spaceId: foreignSpace.id } })
    expect(foreign.status).toBe(400)
    const invalidMove = await call('PATCH', `/api/memos/${memo.id}`, {
      body: { rev: 3, spaceId: foreignSpace.id },
    })
    expect(invalidMove.status).toBe(400)
  })
})

describe('sealed memos', () => {
  const CIPHER = 'memoenc:v1:AAAA:BBBB:CCCC'

  it('stores only the sealed value and keeps owner reads honest', async () => {
    const memo = await createMemo({
      content: 'the plaintext never lands in the row',
      encrypted: true,
      contentCipher: CIPHER,
      tags: ['#private/secret'],
    })
    expect(memo.encrypted).toBe(true)
    expect(memo.content).toBe('')
    expect(memo.title).toBe('')
    expect(memo.contentCipher).toBe(CIPHER)
    expect(memo.tags).toEqual(['private', 'private/secret'])

    const row = sqlite.prepare('SELECT content, title, snippet, content_cipher FROM memos_items WHERE id = ?')
      .get(memo.id) as Record<string, string>
    expect(row.content).toBe('')
    expect(row.title).toBe('')
    expect(row.snippet).toBe('')
    expect(row.content_cipher).toBe(CIPHER)

    const listed = await listMemos()
    expect(listed.items[0]?.contentCipher).toBe(CIPHER)
  })

  it('keeps the seal through an unrelated patch and opens it again', async () => {
    const sealed = await createMemo({ encrypted: true, contentCipher: CIPHER })
    const pinned = await call('PATCH', `/api/memos/${sealed.id}`, {
      body: { rev: 1, pinned: true },
    })
    const pinnedMemo = await json<Memo>(pinned)
    expect(pinnedMemo.encrypted).toBe(true)
    expect(pinnedMemo.content).toBe('')
    expect(pinnedMemo.contentCipher).toBe(CIPHER)

    const opened = await call('PATCH', `/api/memos/${sealed.id}`, {
      body: { rev: 2, encrypted: false, content: 'back in the clear' },
    })
    const openedMemo = await json<Memo>(opened)
    expect(openedMemo.encrypted).toBe(false)
    expect(openedMemo.content).toBe('back in the clear')
    expect(openedMemo.contentCipher).toBe('')
    expect(openedMemo.title).toBe('back in the clear')
  })

  it('refuses half-sealed writes instead of guessing', async () => {
    const missingCipher = await call('POST', '/api/memos', {
      body: { encrypted: true, content: 'x' },
    })
    expect(missingCipher.status).toBe(400)

    const tagsWithoutSeal = await call('POST', '/api/memos', {
      body: { content: 'x', tags: ['a'] },
    })
    expect(tagsWithoutSeal.status).toBe(400)

    const memo = await createMemo({ content: 'x' })
    const cipherWithoutSeal = await call('PATCH', `/api/memos/${memo.id}`, {
      body: { rev: 1, contentCipher: CIPHER },
    })
    expect(cipherWithoutSeal.status).toBe(400)

    const sealed = await createMemo({ encrypted: true, contentCipher: CIPHER })
    const unsealWithoutContent = await call('PATCH', `/api/memos/${sealed.id}`, {
      body: { rev: 1, encrypted: false },
    })
    expect(unsealWithoutContent.status).toBe(400)
  })

  it('never matches a sealed body in a content search', async () => {
    await createMemo({ encrypted: true, contentCipher: CIPHER })
    await createMemo({ content: 'searchable words' })
    const result = await listMemos('?filter=content.contains(%22searchable%22)')
    expect(result.items.map((memo) => memo.content)).toEqual(['searchable words'])
  })

  it('does not repeat a page row when a memo is written between pages', async () => {
    await createMemo({ content: 'one', createdAt: 100 })
    await createMemo({ content: 'two', createdAt: 200 })
    await createMemo({ content: 'three', createdAt: 300 })
    const first = await listMemos('?limit=2')
    expect(first.items.map((memo) => memo.content)).toEqual(['three', 'two'])
    await createMemo({ content: 'newest', createdAt: 400 })
    const second = await listMemos(`?limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`)
    expect(second.items.map((memo) => memo.content)).toEqual(['one'])
    expect(new Set([...first.items, ...second.items].map((memo) => memo.id)).size).toBe(3)
  })

  it('hands the public surface a locked placeholder with no cipher or attachments', async () => {
    const memo = await createMemo({
      content: 'public secret',
      visibility: 'public',
      encrypted: true,
      contentCipher: CIPHER,
      attachmentIds: [],
    })
    insertAttachmentRow({
      id: 'z'.repeat(26),
      userId: OWNER_ID,
      memoId: memo.id,
      storageKey: 'attachments/z.bin',
    })
    const response = await call('GET', '/api/memos/public/explore', { session: null })
    expect(response.status).toBe(200)
    const page = await json<MemoListResponse>(response)
    const item = page.items.find((entry) => entry.id === memo.id)
    expect(item?.encrypted).toBe(true)
    expect(item?.content).toBe('')
    expect(item?.contentCipher).toBe('')
    expect(item?.attachments).toEqual([])
  })

  it('lists only replies in the inbox lane', async () => {
    const parent = await createMemo({ content: 'parent memo' })
    const comment = await json<Memo>(await call('POST', `/api/memos/${parent.id}/comments`, {
      body: { content: 'a reply' },
    }))
    const inbox = await listMemos('?commentsOnly=1')
    expect(inbox.items.map((memo) => memo.id)).toEqual([comment.id])
    expect(inbox.items[0]?.parentId).toBe(parent.id)
    const feed = await listMemos()
    expect(feed.items.map((memo) => memo.id)).toEqual([parent.id])
  })
})
