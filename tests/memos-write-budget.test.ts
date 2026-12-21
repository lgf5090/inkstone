// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import type { ExecutionContext } from 'hono'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Memo, MemoListResponse, MemoSpace } from '../src/shared/memos/types'
import { createApp } from '../src/worker/app'
import type { Env } from '../src/worker/env'
import { hashToken } from '../src/worker/lib/session-store'
import { hashOpaqueToken } from '../src/worker/memos/tokens'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const OWNER_ID = 'user-owner'
const OWNER_TOKEN = 'a'.repeat(64)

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
  body?: unknown
}

async function call(method: string, path: string, options: CallOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { Cookie: `inkstone_session=${OWNER_TOKEN}` }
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

async function createMemo(content: string): Promise<Memo> {
  const response = await call('POST', '/api/memos', { body: { content } })
  expect(response.status, await response.clone().text()).toBe(201)
  return json<Memo>(response)
}

beforeAll(async () => {
  sqlite = new DatabaseSync(':memory:')
  // Schema bootstrap itself batches more statements than the per-request ceiling, so it runs first on
  // an unbounded double; every request afterwards goes through the strict ceilings.
  await app.fetch(new Request('http://localhost/api/health'), testBindings(makeD1(sqlite)), ctx)
  // The suite opts into D1's bound-parameter and batch-statement ceilings so a write path that
  // forgets to chunk fails here instead of in the field.
  env = testBindings(makeD1(sqlite, { maxBoundParameters: 100, maxBatchStatements: 90 }))
  await app.fetch(new Request('http://localhost/api/health'), env, ctx)
})

beforeEach(async () => {
  for (const table of [
    'memos_items', 'memos_tags', 'memos_relations', 'memos_reactions', 'memos_attachments',
    'memos_shares', 'memos_changes', 'memos_versions', 'memos_spaces', 'memos_file_grants',
    'sessions', 'users',
  ]) {
    sqlite.exec(`DELETE FROM ${table}`)
  }
  insertUser(OWNER_ID, 'owner')
  await insertSession(OWNER_TOKEN, OWNER_ID)
})

describe('memo writes within the D1 budget at scale', () => {
  it('runs every batch action over 25 memos without exceeding the query budget', async () => {
    const memos = await Promise.all(Array.from({ length: 25 }, (_, index) => createMemo(`memo ${index} #seed`)))
    const ids = memos.map((memo) => memo.id)
    const spaceResponse = await call('POST', '/api/memos/spaces', { body: { title: 'Scale' } })
    expect(spaceResponse.status).toBe(201)
    const space = await json<MemoSpace>(spaceResponse)

    const archive = await call('POST', '/api/memos/batch', { body: { ids, action: 'archive' } })
    expect(archive.status, await archive.clone().text()).toBe(200)
    expect(await json(archive)).toEqual({ updated: 25, failed: 0 })
    const archived = await json<MemoListResponse>(await call('GET', '/api/memos?state=archived&limit=50'))
    expect(archived.items).toHaveLength(25)
    expect(archived.items.every((memo) => memo.state === 'archived')).toBe(true)

    const restore = await call('POST', '/api/memos/batch', { body: { ids, action: 'restore' } })
    expect(restore.status, await restore.clone().text()).toBe(200)
    expect(await json(restore)).toEqual({ updated: 25, failed: 0 })
    const active = await json<MemoListResponse>(await call('GET', '/api/memos?limit=50'))
    expect(active.items).toHaveLength(25)
    expect(active.items.every((memo) => memo.state === 'normal' && memo.rev === 3)).toBe(true)

    const tag = await call('POST', '/api/memos/batch', { body: { ids, action: 'tag', tag: 'bulk' } })
    expect(tag.status, await tag.clone().text()).toBe(200)
    expect(await json(tag)).toEqual({ updated: 25, failed: 0 })
    const tagged = await json<MemoListResponse>(await call('GET', '/api/memos?limit=50'))
    expect(tagged.items.every((memo) => memo.content.endsWith('\n\n#bulk') && memo.tags.includes('bulk'))).toBe(true)

    const move = await call('POST', '/api/memos/batch', { body: { ids, action: 'move', spaceId: space.id } })
    expect(move.status, await move.clone().text()).toBe(200)
    expect(await json(move)).toEqual({ updated: 25, failed: 0 })
    const moved = await json<MemoListResponse>(await call('GET', '/api/memos?limit=50'))
    expect(moved.items.every((memo) => memo.spaceId === space.id)).toBe(true)

    const trash = await call('POST', '/api/memos/batch', { body: { ids, action: 'trash' } })
    expect(trash.status, await trash.clone().text()).toBe(200)
    expect(await json(trash)).toEqual({ updated: 25, failed: 0 })
    const afterTrash = await json<MemoListResponse>(await call('GET', '/api/memos?limit=50'))
    expect(afterTrash.items).toHaveLength(0)
    expect(Number((sqlite.prepare('SELECT COUNT(*) AS count FROM memos_items WHERE deleted_at IS NOT NULL').get() as { count: number }).count)).toBe(25)
  }, 60_000)

  it('counts unknown ids as failed without losing the valid ones', async () => {
    const first = await createMemo('kept')
    const second = await createMemo('also kept')
    const missingId = 'z'.repeat(26)
    const response = await call('POST', '/api/memos/batch', {
      body: { ids: [first.id, missingId, second.id], action: 'archive' },
    })
    expect(response.status, await response.clone().text()).toBe(200)
    expect(await json(response)).toEqual({ updated: 2, failed: 1 })
  })

  it('deletes a space holding 25 memos in either mode within the D1 budget', async () => {
    const memos = await Promise.all(Array.from({ length: 25 }, (_, index) => createMemo(`space note ${index}`)))
    const ids = memos.map((memo) => memo.id)
    const firstResponse = await call('POST', '/api/memos/spaces', { body: { title: 'Unfile' } })
    expect(firstResponse.status).toBe(201)
    const firstSpace = await json<MemoSpace>(firstResponse)
    const move = await call('POST', '/api/memos/batch', { body: { ids, action: 'move', spaceId: firstSpace.id } })
    expect(move.status, await move.clone().text()).toBe(200)

    const unfile = await call('DELETE', `/api/memos/spaces/${firstSpace.id}`)
    expect(unfile.status, await unfile.clone().text()).toBe(200)
    expect(await json(unfile)).toEqual({ ok: true })
    const unfiled = await json<MemoListResponse>(await call('GET', '/api/memos?limit=50'))
    expect(unfiled.items).toHaveLength(25)
    expect(unfiled.items.every((memo) => memo.spaceId === null)).toBe(true)

    const secondResponse = await call('POST', '/api/memos/spaces', { body: { title: 'Delete' } })
    const secondSpace = await json<MemoSpace>(secondResponse)
    const moveAgain = await call('POST', '/api/memos/batch', { body: { ids, action: 'move', spaceId: secondSpace.id } })
    expect(moveAgain.status, await moveAgain.clone().text()).toBe(200)

    const remove = await call('DELETE', `/api/memos/spaces/${secondSpace.id}?mode=delete`)
    expect(remove.status, await remove.clone().text()).toBe(200)
    expect(await json(remove)).toEqual({ ok: true })
    const remaining = await json<MemoListResponse>(await call('GET', '/api/memos?limit=50'))
    expect(remaining.items).toHaveLength(0)
  }, 60_000)

  it('rewrites and deletes a tag across 25 memos within the D1 budget', async () => {
    await Promise.all(Array.from({ length: 25 }, (_, index) => createMemo(`note ${index} #legacy`)))

    const rename = await call('POST', '/api/memos/tags/rewrite', { body: { from: 'legacy', to: 'fresh', action: 'rename' } })
    expect(rename.status, await rename.clone().text()).toBe(200)
    expect(await json(rename)).toEqual({ updated: 25, encryptedSkipped: 0, deleted: 0 })
    const renamed = await json<MemoListResponse>(await call('GET', '/api/memos?limit=50'))
    expect(renamed.items).toHaveLength(25)
    expect(renamed.items.every((memo) => memo.content.includes('#fresh') && memo.tags.includes('fresh') && !memo.tags.includes('legacy'))).toBe(true)

    const detach = await call('POST', '/api/memos/tags/rewrite', { body: { from: 'fresh', action: 'detach' } })
    expect(detach.status, await detach.clone().text()).toBe(200)
    expect(await json(detach)).toEqual({ updated: 25, encryptedSkipped: 0, deleted: 0 })
    const detached = await json<MemoListResponse>(await call('GET', '/api/memos?limit=50'))
    expect(detached.items.every((memo) => !memo.content.includes('#fresh') && !memo.tags.includes('fresh'))).toBe(true)

    const ids = renamed.items.map((memo) => memo.id)
    const tag = await call('POST', '/api/memos/batch', { body: { ids, action: 'tag', tag: 'junk' } })
    expect(tag.status, await tag.clone().text()).toBe(200)
    const remove = await call('POST', '/api/memos/tags/rewrite', { body: { from: 'junk', action: 'delete' } })
    expect(remove.status, await remove.clone().text()).toBe(200)
    expect(await json(remove)).toEqual({ updated: 0, encryptedSkipped: 0, deleted: 25 })
    const remaining = await json<MemoListResponse>(await call('GET', '/api/memos?limit=50'))
    expect(remaining.items).toHaveLength(0)
    expect(Number((sqlite.prepare('SELECT COUNT(*) AS count FROM memos_items WHERE deleted_at IS NOT NULL').get() as { count: number }).count)).toBe(25)
  }, 60_000)

  it('grants a share page with 16 attachments in one insert within the D1 budget', async () => {
    const now = Math.floor(Date.now() / 1000)
    const memoId = 'm' + '0'.repeat(25)
    const shareId = 's' + '0'.repeat(25)
    const shareToken = 'b'.repeat(43)
    const attachmentIds = Array.from({ length: 16 }, (_, index) => `a${String(index).padStart(25, '0')}`)
    const body = attachmentIds.map((id) => `![photo](/api/memos/files/${id})`).join('\n')
    sqlite.prepare(
      `INSERT INTO memos_items (
         id, user_id, space_id, parent_id, content, title, snippet, visibility,
         state, pinned, has_link, has_code, has_task_list, has_incomplete_tasks, has_location,
         location_placeholder, latitude, longitude, rev, created_at, updated_at
       ) VALUES (?, ?, NULL, NULL, ?, 'shared', '', 'private',
         'normal', 0, 0, 0, 0, 0, 0, NULL, NULL, NULL, 1, ?, ?)`,
    ).run(memoId, OWNER_ID, body, now, now)
    const insertAttachment = sqlite.prepare(
      `INSERT INTO memos_attachments (
         id, user_id, memo_id, filename, mime, size, storage, storage_key, width, height,
         thumbnail_key, media_metadata, motion_group_id, motion_role, created_at, updated_at
       ) VALUES (?, ?, ?, 'photo.png', 'image/png', 4, 'r2', ?, 1, 1, ?, NULL, NULL, NULL, ?, ?)`,
    )
    for (const [index, attachmentId] of attachmentIds.entries()) {
      insertAttachment.run(attachmentId, OWNER_ID, memoId, `memos/photo-${index}`, `memos/thumb-${index}`, now, now)
    }
    sqlite.prepare(
      `INSERT INTO memos_shares (id, user_id, memo_id, token_hash, expires_at, created_at, revoked_at)
       VALUES (?, ?, ?, ?, NULL, ?, NULL)`,
    ).run(shareId, OWNER_ID, memoId, await hashOpaqueToken(shareToken), now)

    const response = await call('GET', `/api/memos/public/shares/${shareToken}`)
    expect(response.status, await response.clone().text()).toBe(200)
    const shared = await json<Memo>(response)
    expect(shared.attachments).toHaveLength(16)
    for (const attachment of shared.attachments) {
      const grant = new URL(attachment.url, 'http://localhost').searchParams.get('grant')
      const thumbGrant = new URL(attachment.thumbnailUrl!, 'http://localhost').searchParams.get('grant')
      expect(grant).toBeTruthy()
      expect(thumbGrant).toBe(grant)
      expect(shared.content).toContain(`/api/memos/files/${attachment.id}?grant=${encodeURIComponent(grant!)}`)
    }
    expect(shared.attachments[0]!.url).toContain('/api/memos/files/')
    expect(Number((sqlite.prepare('SELECT COUNT(*) AS count FROM memos_file_grants').get() as { count: number }).count)).toBe(16)
  }, 60_000)
})