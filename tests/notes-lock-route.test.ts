// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import type { ExecutionContext } from 'hono'
import { beforeEach, describe, expect, it } from 'vitest'
import { SCHEMA_MIGRATIONS, SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { tagSelectQuery } from '../src/worker/db/rows'
import { notesRoutes } from '../src/worker/routes/notes'
import { SearchStore } from '../src/worker/search/store'
import { emptyParsedQuery } from '../src/shared/search-query'
import { LIMITS } from '../src/shared/constants'
import {
  NOTE_LOCK_KDF_MAX_ITERATIONS,
  NOTE_LOCK_KDF_MIN_ITERATIONS,
  NoteLockSession,
  sealNote,
} from '../src/shared/crypto'
import { errorResponse } from '../src/worker/lib/errors'
import type { AppBindings, Env } from '../src/worker/env'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'

const USER = 'user-a'
const FAST = { iterations: NOTE_LOCK_KDF_MIN_ITERATIONS }

let sqlite: DatabaseSync
let app: Hono<AppBindings>
let env: Env
const ctx: ExecutionContext = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} }

function seedNote(): void {
  sqlite.prepare(
    `INSERT INTO notes (id, user_id, title, content, excerpt, rev, word_count, char_count,
       is_pinned, is_starred, is_archived, is_encrypted, position, content_hash, created_at, updated_at)
     VALUES ('n1', ?, 'Secret title', 'visible body\nmore words', 'visible body', 1, 2, 12, 0, 0, 0, 0, 0, '', 1, 1)`,
  ).run(USER)
  sqlite.prepare(
    `INSERT INTO note_versions (id, note_id, user_id, title, content, size, created_at)
     VALUES ('v1', 'n1', ?, 'Secret title', 'older plaintext', 15, 1)`,
  ).run(USER)
  sqlite.prepare(
    `INSERT INTO shares (slug, note_id, user_id, created_at) VALUES ('s1', 'n1', ?, 1)`,
  ).run(USER)
  sqlite.prepare(
    `INSERT INTO links (source_note_id, target_key, target_title, target_note_id, user_id)
     VALUES ('n2', 'secret-title', 'Secret title', 'n1', ?)`,
  ).run(USER)
  sqlite.prepare(
    `INSERT INTO links (source_note_id, target_key, target_title, target_note_id, user_id)
     VALUES ('n1', 'other-title', 'Other title', 'n2', ?)`,
  ).run(USER)
  sqlite.prepare(
    `INSERT INTO links (source_note_id, target_key, target_title, target_note_id, user_id)
     VALUES ('n3', 'secret-title', 'Secret title', NULL, ?)`,
  ).run(USER)
  sqlite.prepare(
    `INSERT INTO ai_note_embeddings (user_id, note_id, model, vector, indexed_at)
     VALUES (?, 'n1', 'test', '[]', 1)`,
  ).run(USER)
  sqlite.prepare(
    `INSERT INTO fts_index_queue (user_id, note_id, kind, created_at) VALUES (?, 'n1', 'upsert', 1)`,
  ).run(USER)
  sqlite.prepare(`INSERT INTO notes_fts (note_id, user_id, title, body) VALUES ('n1', ?, 'Secret title', 'visible body')`).run(USER)
  sqlite.prepare(`INSERT INTO tags (id, user_id, name, is_manual, created_at) VALUES ('tag-secret', ?, 'secret-tag', 0, 1)`).run(USER)
  sqlite.prepare(`INSERT INTO tags (id, user_id, name, is_manual, created_at) VALUES ('tag-manual', ?, 'manual-tag', 1, 1)`).run(USER)
  sqlite.prepare(`INSERT INTO note_tags (note_id, tag_id) VALUES ('n1', 'tag-secret'), ('n1', 'tag-manual')`).run()
  sqlite.prepare(`INSERT INTO note_properties (user_id, note_id, key, key_key, ordinal, kind, is_array, value_text)
    VALUES (?, 'n1', 'status', 'status', 0, 'text', 0, 'active')`).run(USER)
  sqlite.prepare(`INSERT INTO note_task_reminders (user_id, id, note_id, line_number, title, due_day, completed, updated_at)
    VALUES (?, 'reminder-1', 'n1', 1, 'Pay rent', '2026-12-31', 0, 1)`).run(USER)
  sqlite.prepare(`INSERT INTO mcp_operations (user_id, operation_id, tool, request_hash, response_json, created_at)
    VALUES (?, 'op-seal-1', 'create_note', 'h', ?, 1)`).run(USER, JSON.stringify({ id: 'n1', title: 'Secret title', excerpt: 'visible body' }))
  sqlite.prepare(`INSERT INTO mcp_operations (user_id, operation_id, tool, request_hash, response_json, created_at)
    VALUES (?, 'op-other', 'create_note', 'h', ?, 1)`).run(USER, JSON.stringify({ id: 'n2', title: 'Other', excerpt: '' }))
  sqlite.prepare(`INSERT INTO note_webhook_deliveries
    (id, webhook_id, user_id, event, payload, attempts, next_attempt_at, status, last_error, created_at)
    VALUES ('nwd_pending', 'wh1', ?, 'note.updated', ?, 0, 1, 'pending', '', 1)`).run(USER, JSON.stringify({ id: 'n1', note: { id: 'n1', title: 'Secret title' } }))
  sqlite.prepare(`INSERT INTO note_webhook_deliveries
    (id, webhook_id, user_id, event, payload, attempts, next_attempt_at, status, last_error, created_at)
    VALUES ('nwd_other', 'wh1', ?, 'note.updated', ?, 0, 1, 'pending', '', 1)`).run(USER, JSON.stringify({ id: 'n2', note: { id: 'n2', title: 'Other' } }))
}

async function patch(body: Record<string, unknown>): Promise<Response> {
  return app.fetch(new Request('http://localhost/api/notes/n1', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }), env, ctx)
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(SCHEMA_STATEMENTS.join(';'))
  sqlite.exec('CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(note_id, user_id, title, body, tokenize = "unicode61 remove_diacritics 2")')
  env = testBindings(makeD1(sqlite))
  app = new Hono<AppBindings>()
  app.onError((err, c) => errorResponse(c, err))
  app.use('*', async (c, next) => {
    c.set('userId', USER)
    c.set('database', { ftsEnabled: true })
    await next()
  })
  app.route('/api/notes', notesRoutes)
  seedNote()
})

describe('a sealed note writes only ciphertext', () => {
  it('stores envelopes, clears the derived row, and removes plaintext projections', async () => {
    const session = await NoteLockSession.create('pw', FAST)
    const sealed = await sealNote(session, 'n1', { title: 'Secret title', content: 'visible body\nmore words' })

    const response = await patch({
      rev: 1,
      title: sealed.title,
      content: sealed.content,
      isEncrypted: true,
      quiet: true,
    })
    expect(response.status).toBe(200)
    const note = await response.json() as { isEncrypted: boolean; title: string; content: string; excerpt: string; wordCount: number }
    expect(note.isEncrypted).toBe(true)
    expect(note.title).toBe(sealed.title)
    expect(note.content).toBe(sealed.content)
    expect(note.excerpt).toBe('')
    expect(note.wordCount).toBe(0)

    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM note_versions WHERE note_id = 'n1'`).get()).toMatchObject({ n: 0 })
    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM links WHERE target_note_id = 'n1'`).get()).toMatchObject({ n: 0 })
    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM links WHERE source_note_id = 'n1'`).get()).toMatchObject({ n: 0 })
    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM links WHERE source_note_id = 'n3' AND target_note_id IS NULL`).get()).toMatchObject({ n: 1 })
    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM ai_note_embeddings WHERE note_id = 'n1'`).get()).toMatchObject({ n: 0 })
    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM fts_index_queue WHERE note_id = 'n1'`).get()).toMatchObject({ n: 0 })
    expect(sqlite.prepare(`SELECT is_enabled AS enabled FROM shares WHERE note_id = 'n1'`).get()).toMatchObject({ enabled: 0 })
    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM notes_fts WHERE note_id = 'n1'`).get()).toMatchObject({ n: 0 })
    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM note_tags WHERE note_id = 'n1'`).get()).toMatchObject({ n: 0 })
    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM note_properties WHERE note_id = 'n1'`).get()).toMatchObject({ n: 0 })
    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM note_task_reminders WHERE note_id = 'n1'`).get()).toMatchObject({ n: 0 })
    // Cached MCP responses and unsent webhook payloads carried the plaintext title/excerpt too.
    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM mcp_operations WHERE user_id = ? AND operation_id = 'op-seal-1'`).get(USER)).toMatchObject({ n: 0 })
    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM mcp_operations WHERE user_id = ? AND operation_id = 'op-other'`).get(USER)).toMatchObject({ n: 1 })
    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM note_webhook_deliveries WHERE id = 'nwd_pending'`).get()).toMatchObject({ n: 0 })
    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM note_webhook_deliveries WHERE id = 'nwd_other'`).get()).toMatchObject({ n: 1 })
    // The auto tag derived from this note lost its last reference and goes; a manual tag stays.
    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM tags WHERE id = 'tag-secret'`).get()).toMatchObject({ n: 0 })
    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM tags WHERE id = 'tag-manual'`).get()).toMatchObject({ n: 1 })
  })

  it('keeps tag listings blind to a locked note even when a stale tag link survives', () => {
    sqlite.prepare(`UPDATE notes SET is_encrypted = 1, deleted_at = NULL, is_archived = 0 WHERE id = 'n1'`).run()
    const rows = (sqlite.prepare(`${tagSelectQuery('t.user_id = ?1')} ORDER BY t.name`).all(USER) as Array<Record<string, unknown>>)
      .map((row) => ({ id: row.id, name: row.name, note_count: row.note_count }))
    expect(rows).toEqual([
      { id: 'tag-manual', name: 'manual-tag', note_count: 0 },
      { id: 'tag-secret', name: 'secret-tag', note_count: 0 },
    ])
  })

  it('rolls the lock and every plaintext projection back together when the batch fails', async () => {
    const session = await NoteLockSession.create('pw', FAST)
    const sealed = await sealNote(session, 'n1', { title: 'Secret title', content: 'visible body\nmore words' })
    sqlite.exec('DROP TABLE blog_pages')

    const response = await patch({ rev: 1, title: sealed.title, content: sealed.content, isEncrypted: true, quiet: true })

    expect(response.status).toBe(500)
    expect(sqlite.prepare(`SELECT is_encrypted, rev, content FROM notes WHERE id = 'n1'`).get())
      .toMatchObject({ is_encrypted: 0, rev: 1, content: 'visible body\nmore words' })
    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM note_versions WHERE note_id = 'n1'`).get()).toMatchObject({ n: 1 })
    expect(sqlite.prepare(`SELECT is_enabled FROM shares WHERE note_id = 'n1'`).get()).toMatchObject({ is_enabled: 1 })
    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM mcp_operations WHERE user_id = ? AND operation_id = 'op-seal-1'`).get(USER)).toMatchObject({ n: 1 })
    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM note_webhook_deliveries WHERE id = 'nwd_pending'`).get()).toMatchObject({ n: 1 })
  })

  it('refuses oversized plaintext when removing a lock', async () => {
    const session = await NoteLockSession.create('pw', FAST)
    const sealed = await sealNote(session, 'n1', { title: 'Secret title', content: 'visible body' })
    expect((await patch({ rev: 1, title: sealed.title, content: sealed.content, isEncrypted: true, quiet: true })).status).toBe(200)

    const response = await patch({
      rev: 2,
      title: 'Secret title',
      content: 'a'.repeat(LIMITS.contentMaxBytes + 1),
      isEncrypted: false,
    })
    expect(response.status).toBe(413)
    expect(sqlite.prepare(`SELECT is_encrypted FROM notes WHERE id = 'n1'`).get()).toMatchObject({ is_encrypted: 1 })
  })

  it('refuses a sealed title beyond the envelope byte limit', async () => {
    const session = await NoteLockSession.create('pw', FAST)
    const sealed = await sealNote(session, 'n1', { title: 'Secret title', content: 'visible body' })
    const title = `memoenc:v1:${'a'.repeat(LIMITS.noteLockTitleMaxBytes)}:iv:ct`

    const response = await patch({ rev: 1, title, content: sealed.content, isEncrypted: true, quiet: true })
    expect(response.status).toBe(413)
  })

  it('refuses a plaintext text edit while the note is locked', async () => {
    const session = await NoteLockSession.create('pw', FAST)
    const sealed = await sealNote(session, 'n1', { title: 'Secret title', content: 'visible body\nmore words' })
    expect((await patch({ rev: 1, title: sealed.title, content: sealed.content, isEncrypted: true })).status).toBe(200)

    const refused = await patch({ rev: 2, content: 'attacker plaintext' })
    expect(refused.status).toBe(409)
    const body = await refused.json() as { error: { details: { server: { content: string } } } }
    expect(body.error.details.server.content).toBe(sealed.content)
  })

  it('refuses an "encrypted" write whose fields are not envelopes', async () => {
    const response = await patch({ rev: 1, title: 'plain', content: 'plain', isEncrypted: true })
    expect(response.status).toBe(400)
  })

  it('accepts a matching legacy v1 field pair', async () => {
    const session = await NoteLockSession.create('pw')
    const title = await session.seal('Secret title')
    const content = await session.seal('visible body')

    const response = await patch({ rev: 1, title, content, isEncrypted: true, quiet: true })
    expect(response.status).toBe(200)
  })

  it('rejects an oversized v2 iteration count before storing the lock', async () => {
    const sealed = await sealNote(await NoteLockSession.create('pw', FAST), 'n1', { title: 't', content: 'c' })
    const title = sealed.title.replace(
      `memoenc:v2:${FAST.iterations}:`,
      `memoenc:v2:${NOTE_LOCK_KDF_MAX_ITERATIONS + 1}:`,
    )

    const response = await patch({ rev: 1, title, content: sealed.content, isEncrypted: true })
    expect(response.status).toBe(400)
    expect(sqlite.prepare(`SELECT is_encrypted, title FROM notes WHERE id = 'n1'`).get())
      .toMatchObject({ is_encrypted: 0, title: 'Secret title' })
  })

  it('rejects fields whose salts do not match', async () => {
    const sealed = await sealNote(await NoteLockSession.create('pw', FAST), 'n1', { title: 't', content: 'c' })
    const [, , iv, data] = sealed.title.slice('memoenc:v2:'.length).split(':')
    const title = `memoenc:v2:${FAST.iterations}:${'A'.repeat(22)}:${iv}:${data}`

    const response = await patch({ rev: 1, title, content: sealed.content, isEncrypted: true })
    expect(response.status).toBe(400)
    expect(sqlite.prepare(`SELECT is_encrypted FROM notes WHERE id = 'n1'`).get())
      .toMatchObject({ is_encrypted: 0 })
  })

  it('refuses to duplicate a locked note', async () => {
    const session = await NoteLockSession.create('pw', FAST)
    const sealed = await sealNote(session, 'n1', { title: 'Secret title', content: 'visible body' })
    expect((await patch({ rev: 1, title: sealed.title, content: sealed.content, isEncrypted: true })).status).toBe(200)
    const response = await app.fetch(new Request('http://localhost/api/notes/n1/duplicate', { method: 'POST' }), env, ctx)
    expect(response.status).toBe(409)
  })
})

describe('removing a lock returns the note to plaintext', () => {
  it('writes the decrypted text back and rebuilds the derived row', async () => {
    const session = await NoteLockSession.create('pw', FAST)
    const sealed = await sealNote(session, 'n1', { title: 'Secret title', content: 'visible body\nmore words' })
    expect((await patch({ rev: 1, title: sealed.title, content: sealed.content, isEncrypted: true })).status).toBe(200)

    const opened = await patch({ rev: 2, title: 'Secret title', content: 'visible body\nmore words', isEncrypted: false })
    expect(opened.status).toBe(200)
    const note = await opened.json() as { isEncrypted: boolean; title: string; content: string; excerpt: string; wordCount: number }
    expect(note.isEncrypted).toBe(false)
    expect(note.title).toBe('Secret title')
    expect(note.content).toBe('visible body\nmore words')
    expect(note.excerpt).toBe('visible body more words')
    expect(note.wordCount).toBeGreaterThan(0)
  })
})

describe('search ignores locked notes', () => {
  it('does not match an encrypted note by its title or body', async () => {
    const session = await NoteLockSession.create('pw', FAST)
    const sealed = await sealNote(session, 'n1', { title: 'Secret title', content: 'visible body' })
    expect((await patch({ rev: 1, title: sealed.title, content: sealed.content, isEncrypted: true })).status).toBe(200)
    const store = new SearchStore(env.DB, USER)
    const rows = await store.likeNoteRows({ ...emptyParsedQuery(), terms: ['secret'] }, 10)
    expect(rows).toEqual([])
  })
})

describe('the lock column migration', () => {
  it('adds the lock column once and repairs the effect of a reused 266 for Memos', () => {
    const repair = SCHEMA_MIGRATIONS.find((entry) => entry.version === 268)
    expect(repair).toMatchObject({
      skipIfColumnExists: { table: 'memos_items', column: 'content_cipher' },
      statements: ['ALTER TABLE memos_items ADD COLUMN content_cipher TEXT NOT NULL DEFAULT \'\''],
    })

    const migration = SCHEMA_MIGRATIONS.find((entry) => entry.version === 269)
    expect(migration).toMatchObject({
      skipIfColumnExists: { table: 'notes', column: 'is_encrypted' },
      statements: ['ALTER TABLE notes ADD COLUMN is_encrypted INTEGER NOT NULL DEFAULT 0'],
    })
    // The fresh boot already builds the shape; the migration is the step for an existing database.
    expect(SCHEMA_STATEMENTS.join(';')).toMatch(/CREATE TABLE IF NOT EXISTS notes[\s\S]*is_encrypted/)
  })
})
