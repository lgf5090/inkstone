// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import type { ExecutionContext } from 'hono'
import { beforeEach, describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { notesRoutes } from '../src/worker/routes/notes'
import { purgeExpiredNotesTrash } from '../src/worker/notes/notes-purge'
import { rewritePropertyInNotes } from '../src/worker/notes/property-rewrite'
import type { AppBindings } from '../src/worker/env'
import { makeD1 } from './doubles/d1-sqlite'

const USER = 'user-notes'
const TREE = '/api/notes'

let db: D1Database

const ctx: ExecutionContext = {
  waitUntil: () => {},
  passThroughOnException: () => {},
  props: {},
}

const app = new Hono<AppBindings>()
app.onError((err, c) => errorResponse(c, err))
app.use('*', async (c, next) => {
  c.set('userId', USER)
  c.set('database', { ftsEnabled: false } as never)
  await next()
})
app.route(TREE, notesRoutes)

function env(): AppBindings['Bindings'] {
  return { DB: db } as unknown as AppBindings['Bindings']
}

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  return app.fetch(new Request(`http://localhost${TREE}${path === '/' ? '' : path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env(), ctx)
}

beforeEach(() => {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
})

describe('notes routes', () => {
  it('creates a note and hands back the body it stored', async () => {
    const response = await call('POST', '/', { title: 'Roadmap', content: '# Plan' })

    expect(response.status).toBe(201)
    const note = await response.json() as { id: string; title: string; content: string; rev: number }
    expect(note.title).toBe('Roadmap')
    expect(note.content).toBe('# Plan')
    expect(note.rev).toBe(1)
    expect(note.id).toMatch(/^[0-9a-z]{26}$/)
  })

  it('creates a note already pinned when asked', async () => {
    const response = await call('POST', '/', { title: 'Pinned', content: 'top', isPinned: true })

    expect(response.status).toBe(201)
    const note = await response.json() as { id: string; isPinned: boolean }
    expect(note.isPinned).toBe(true)
    const fetched = await (await call('GET', `/${note.id}`)).json() as { isPinned: boolean }
    expect(fetched.isPinned).toBe(true)
  })

  it('refuses a non-boolean isPinned on create', async () => {
    const response = await call('POST', '/', { title: 'Bad flag', content: 'body', isPinned: 'yes' })

    expect(response.status).toBe(400)
  })

  it('empties a large trash in bounded batches and reports whether more remain', async () => {
    const now = Date.now()
    const insert = (i: number) => db.prepare(
      `INSERT INTO notes (id, user_id, folder_id, title, content, excerpt, rev, word_count, char_count,
         is_pinned, is_starred, is_archived, position, content_hash, created_at, updated_at, deleted_at)
       VALUES (?1, ?2, NULL, ?3, '', '', 1, 0, 0, 0, 0, 0, ?4, 'hash', ?4, ?4, ?4)`,
    ).bind(`trash${String(i).padStart(5, '0')}`, USER, `Trash ${i}`, now)
    const statements = Array.from({ length: 1200 }, (_, i) => insert(i))
    for (let i = 0; i < statements.length; i += 500) await db.batch(statements.slice(i, i + 500))

    const first = await (await call('POST', '/trash/empty', { maxBatches: 1 })).json() as { purged: number; hasMore: boolean; cursor: string | null }
    expect(first.purged).toBe(500)
    expect(first.hasMore).toBe(true)
    expect(first.cursor).toBeTruthy()

    const rest = await (await call('POST', '/trash/empty', {})).json() as { purged: number; hasMore: boolean; cursor: string | null }
    expect(rest.purged).toBe(700)
    expect(rest.hasMore).toBe(false)
    expect(rest.cursor).toBeNull()
    expect((await call('POST', '/trash/empty', { maxBatches: 'many' })).status).toBe(400)
  })

  it('freezes the empty-trash scope to the first cutoff and reports confirmed ids', async () => {
    const insert = (id: string, deletedAt: number) => db.prepare(
      `INSERT INTO notes (id, user_id, folder_id, title, content, excerpt, rev, word_count, char_count,
         is_pinned, is_starred, is_archived, position, content_hash, created_at, updated_at, deleted_at)
       VALUES (?1, ?2, NULL, ?3, '', '', 1, 0, 0, 0, 0, 0, 0, 'hash', ?4, ?4, ?5)`,
    ).bind(id, USER, id, deletedAt, deletedAt)
    await insert('01aaaaaaaaaaaaaaaaaaaaaaaa', 1_000).run()
    await insert('01bbbbbbbbbbbbbbbbbbbbbbbb', 2_000).run()

    const first = await (await call('POST', '/trash/empty', { cutoff: 1_500, maxBatches: 10 })).json() as {
      purged: number; purgedIds: string[]; hasMore: boolean; cursor: string | null; cutoff: number; remaining: number
    }
    expect(first.purged).toBe(1)
    expect(first.purgedIds).toEqual(['01aaaaaaaaaaaaaaaaaaaaaaaa'])
    expect(first.cutoff).toBe(1_500)
    expect(first.hasMore).toBe(false)
    expect(first.remaining).toBe(0)
    expect((await call('GET', '/01bbbbbbbbbbbbbbbbbbbbbbbb')).status).toBe(200)
    expect((await call('POST', '/trash/empty', { cutoff: -1 })).status).toBe(400)
    expect((await call('POST', '/trash/empty', { cursor: 'bad cursor!' })).status).toBe(400)
  })

  it('refuses to edit, duplicate or restore a version of a note in the trash', async () => {
    const created = await (await call('POST', '/', { title: 'Trashed', content: 'first' })).json() as { id: string }
    expect((await call('PATCH', `/${created.id}`, { rev: 1, content: 'second' })).status).toBe(200)
    const versions = await (await call('GET', `/${created.id}/versions`)).json() as { versions: Array<{ id: string }> }
    expect(versions.versions.length).toBeGreaterThan(0)
    const versionId = versions.versions[0]!.id
    const deleted = await (await call('DELETE', `/${created.id}`)).json() as { rev: number }
    expect((await call('PATCH', `/${created.id}`, { rev: deleted.rev, title: 'Zombie' })).status).toBe(404)
    expect((await call('POST', `/${created.id}/duplicate`, {})).status).toBe(404)
    expect((await call('POST', `/${created.id}/versions/${versionId}/restore`, {})).status).toBe(404)
  })

  it('refuses a body over the content ceiling', async () => {
    const response = await call('POST', '/', { title: 'Huge', content: 'x'.repeat(2_100_000) })

    expect(response.status).toBe(413)
    const listed = await (await call('GET', '/')).json() as { notes: unknown[] }
    expect(listed.notes).toHaveLength(0)
  })

  it('rejects a cursor it cannot decode', async () => {
    const response = await call('GET', '?cursor=not-a-cursor')

    expect(response.status).toBe(400)
  })

  it('answers a stale revision with the copy the server kept', async () => {
    const created = await (await call('POST', '/', { title: 'Shared', content: 'first' })).json() as { id: string }
    const first = await call('PATCH', `/${created.id}`, { rev: 1, content: 'second' })
    expect(first.status).toBe(200)

    const stale = await call('PATCH', `/${created.id}`, { rev: 1, content: 'third' })

    expect(stale.status).toBe(409)
    const body = await stale.json() as { error?: { details?: { server?: { content?: string; rev?: number } } } }
    expect(body.error?.details?.server?.content).toBe('second')
    expect(body.error?.details?.server?.rev).toBe(2)
  })

  it('omits the server body from a stale metadata patch when asked for the summary', async () => {
    const created = await (await call('POST', '/', { title: 'Shared', content: 'first' })).json() as { id: string }
    await call('PATCH', `/${created.id}`, { rev: 1, content: 'second' })

    const stale = await call('PATCH', `/${created.id}?conflictBody=summary`, { rev: 1, isStarred: true })

    expect(stale.status).toBe(409)
    const body = await stale.json() as { error?: { details?: { server?: { content?: string; rev?: number } } } }
    expect(body.error?.details?.server?.rev).toBe(2)
    expect(body.error?.details?.server).not.toHaveProperty('content')

    const withBody = await call('PATCH', `/${created.id}?conflictBody=summary`, { rev: 1, content: 'third' })
    const withBodyJson = await withBody.json() as { error?: { details?: { server?: { content?: string } } } }
    expect(withBodyJson.error?.details?.server?.content).toBe('second')
  })

  it('answers a metadata patch with a small summary and leaves the stored body untouched', async () => {
    const big = 'a'.repeat(1_500_000)
    const created = await (await call('POST', '/', { title: 'Big', content: big })).json() as { id: string; rev: number }
    const patched = await call('PATCH', `/${created.id}`, { rev: 1, isStarred: true })
    const text = await patched.text()

    expect(patched.status).toBe(200)
    expect(text.length).toBeLessThan(2048)
    expect(text).not.toContain('content')
    const summary = JSON.parse(text) as { isStarred: boolean; rev: number; wordCount: number }
    expect(summary.isStarred).toBe(true)
    expect(summary.rev).toBe(2)
    expect(summary.wordCount).toBe(1)

    const full = await call('GET', `/${created.id}`)
    const note = await full.json() as { content: string; isStarred: boolean }
    expect(note.isStarred).toBe(true)
    expect(note.content).toBe(big)
  })

  it('keeps the full note response for legacy callers that ask for it', async () => {
    const created = await (await call('POST', '/', { title: 'Compat', content: 'body' })).json() as { id: string }

    const byQuery = await (await call('PATCH', `/${created.id}?full=1`, { rev: 1, isPinned: true })).json() as { content?: string; isPinned: boolean }
    expect(byQuery.isPinned).toBe(true)
    expect(byQuery.content).toBe('body')

    const response = await app.fetch(new Request(`http://localhost/api/notes/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'X-Note-Response': 'full' },
      body: JSON.stringify({ rev: 2, isArchived: true }),
    }), env(), ctx)
    const byHeader = await response.json() as { content?: string; isArchived: boolean }
    expect(byHeader.isArchived).toBe(true)
    expect(byHeader.content).toBe('body')
  })

  it('still returns the full server copy on a stale metadata patch without the summary hint', async () => {
    const created = await (await call('POST', '/', { title: 'Shared', content: 'first' })).json() as { id: string }
    await call('PATCH', `/${created.id}`, { rev: 1, content: 'second' })

    const stale = await call('PATCH', `/${created.id}`, { rev: 1, isStarred: true })

    expect(stale.status).toBe(409)
    const body = await stale.json() as { error?: { details?: { server?: { content?: string; rev?: number } } } }
    expect(body.error?.details?.server?.content).toBe('second')
    expect(body.error?.details?.server?.rev).toBe(2)
  })

  it('extracts a selected range into a new note, replaces it with a link, and snapshots the source', async () => {
    const source = await (await call('POST', '/', { title: 'Source', content: 'Alpha\nkeep\nBeta body #moved' })).json() as { id: string; content: string }
    const from = source.content.indexOf('Beta')
    const response = await call('POST', '/extract', {
      sourceId: source.id,
      from,
      to: source.content.length,
      target: { title: 'Extracted' },
      replace: 'link',
      includeTags: true,
    })
    expect(response.status).toBe(200)
    const result = await response.json() as { source: { content: string; rev: number }; target: { id: string; title: string; content: string; rev: number }; createdTarget: boolean }
    expect(result.createdTarget).toBe(true)
    expect(result.source.rev).toBe(2)
    expect(result.source.content).toContain('[[Extracted]]')
    expect(result.source.content).not.toContain('Beta body')
    expect(result.target.title).toBe('Extracted')
    expect(result.target.content).toContain('Beta body')
    expect(result.target.rev).toBe(1)
    const versions = await (await call('GET', `/${source.id}/versions`)).json() as { versions: unknown[] }
    expect(versions.versions.length).toBeGreaterThanOrEqual(1)
  })

  it('extracts into an existing target note and appends the selection', async () => {
    const source = await (await call('POST', '/', { title: 'Source', content: 'keep SELECTED tail' })).json() as { id: string; content: string }
    const target = await (await call('POST', '/', { title: 'Target', content: 'Existing body' })).json() as { id: string }
    const from = source.content.indexOf('SELECTED')
    const to = from + 'SELECTED'.length
    const response = await call('POST', '/extract', {
      sourceId: source.id,
      from,
      to,
      target: { id: target.id },
      replace: 'embed',
    })
    expect(response.status).toBe(200)
    const result = await response.json() as { source: { content: string }; target: { content: string; rev: number }; createdTarget: boolean }
    expect(result.createdTarget).toBe(false)
    expect(result.source.content).toContain('![[Target]]')
    expect(result.target.content).toContain('Existing body')
    expect(result.target.content).toContain('SELECTED')
    expect(result.target.rev).toBe(2)
  })

  it('refuses an extract range outside the source body', async () => {
    const source = await (await call('POST', '/', { title: 'Source', content: 'short' })).json() as { id: string }
    const response = await call('POST', '/extract', {
      sourceId: source.id,
      from: 0,
      to: 99,
      target: { title: 'Extracted' },
      replace: 'none',
    })
    expect(response.status).toBe(400)
  })

  it('merges into a new note while keeping the originals and retargeting links', async () => {
    const a = await (await call('POST', '/', { title: 'A', content: 'A body #shared' })).json() as { id: string; rev: number }
    const b = await (await call('POST', '/', { title: 'B', content: 'B body' })).json() as { id: string; rev: number }
    const linker = await (await call('POST', '/', { title: 'C', content: '[[A]] and [[B]]' })).json() as { id: string }
    const response = await call('POST', `/${a.id}/merge`, {
      rev: a.rev,
      sources: [{ id: b.id, rev: b.rev }],
      mode: 'into-new',
      keepSources: true,
    })
    expect(response.status).toBe(200)
    const result = await response.json() as { note: { id: string; title: string; content: string; rev: number }; merged: number; keptSources: boolean }
    expect(result.keptSources).toBe(true)
    expect(result.merged).toBe(2)
    expect(result.note.id).not.toBe(a.id)
    expect(result.note.title).toContain('merged')
    expect(result.note.content).toContain('A body')
    expect(result.note.content).toContain('B body')
    expect(result.note.content).toContain('#shared')
    expect((await call('GET', `/${a.id}`)).status).toBe(200)
    expect((await call('GET', `/${b.id}`)).status).toBe(200)
    const backlinks = await (await call('GET', `/${result.note.id}/backlinks`)).json() as { linked: Array<{ id?: string; sourceId?: string }>; backlinks?: Array<{ id?: string; sourceId?: string }> }
    expect(JSON.stringify(backlinks)).toContain(linker.id)
  })

  it('merges into a new note and trashes the originals when keepSources is false', async () => {
    const a = await (await call('POST', '/', { title: 'A', content: 'A body' })).json() as { id: string; rev: number }
    const b = await (await call('POST', '/', { title: 'B', content: 'B body' })).json() as { id: string; rev: number }
    const response = await call('POST', `/${a.id}/merge`, {
      rev: a.rev,
      sources: [{ id: b.id, rev: b.rev }],
      mode: 'into-new',
      keepSources: false,
    })
    expect(response.status).toBe(200)
    const result = await response.json() as { note: { id: string }; keptSources: boolean }
    expect(result.keptSources).toBe(false)
    for (const id of [a.id, b.id]) {
      const row = await db.prepare('SELECT deleted_at FROM notes WHERE id = ?1 AND user_id = ?2').bind(id, USER).first<{ deleted_at: number | null }>()
      expect(row?.deleted_at).not.toBeNull()
    }
  })

  it('refuses a merge without a source', async () => {
    const created = await (await call('POST', '/', { title: 'Target', content: 'body' })).json() as { id: string }

    const response = await call('POST', `/${created.id}/merge`, { sources: [] })

    expect(response.status).toBe(400)
  })

  it('refuses a webhook that is not an https address', async () => {
    const response = await call('POST', '/webhooks', { title: 'Hook', url: 'http://example.com/hook' })

    expect(response.status).toBe(400)
  })

  it('deletes one version without touching the note, and says so twice', async () => {
    const created = await (await call('POST', '/', { title: 'Snapshots', content: 'first' })).json() as { id: string }
    await call('PATCH', `/${created.id}`, { rev: 1, content: 'second' })
    const listed = await (await call('GET', `/${created.id}/versions`)).json() as { versions: { id: string }[] }
    expect(listed.versions.length).toBeGreaterThan(0)

    const removed = await call('DELETE', `/${created.id}/versions/${listed.versions[0]!.id}`)

    expect(removed.status).toBe(200)
    const after = await (await call('GET', `/${created.id}/versions`)).json() as { versions: { id: string }[] }
    expect(after.versions.some((version) => version.id === listed.versions[0]!.id)).toBe(false)
    const note = await (await call('GET', `/${created.id}`)).json() as { content: string }
    expect(note.content).toBe('second')
    expect((await call('DELETE', `/${created.id}/versions/${listed.versions[0]!.id}`)).status).toBe(404)
  })

  it('empties the trash only after the retention window has passed', async () => {
    const stale = await (await call('POST', '/', { title: 'Stale', content: 'old' })).json() as { id: string }
    const fresh = await (await call('POST', '/', { title: 'Fresh', content: 'new' })).json() as { id: string }
    await call('DELETE', `/${stale.id}`)
    await call('DELETE', `/${fresh.id}`)
    const now = Date.now()
    await db.prepare('UPDATE notes SET deleted_at = ? WHERE id = ?').bind(now - 31 * 86_400_000, stale.id).run()
    await db.prepare('UPDATE notes SET deleted_at = ? WHERE id = ?').bind(now - 86_400_000, fresh.id).run()

    const purged = await purgeExpiredNotesTrash(db, now, false)

    expect(purged).toBe(1)
    expect((await call('GET', `/${stale.id}`)).status).toBe(404)
    expect((await call('GET', `/${fresh.id}`)).status).toBe(200)
  })

  it('keeps trashed notes forever when the account sets retention to zero', async () => {
    await db.prepare(
      `INSERT INTO chat_settings (user_id, config, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT(user_id) DO UPDATE SET config = excluded.config, updated_at = excluded.updated_at`,
    ).bind(USER, JSON.stringify({ notes: { trashRetentionDays: 0 } }), Date.now()).run()
    const note = await (await call('POST', '/', { title: 'Forever', content: 'old' })).json() as { id: string }
    await call('DELETE', `/${note.id}`)
    const now = Date.now()
    await db.prepare('UPDATE notes SET deleted_at = ? WHERE id = ?').bind(now - 400 * 86_400_000, note.id).run()

    expect(await purgeExpiredNotesTrash(db, now, false)).toBe(0)
    expect((await call('GET', `/${note.id}`)).status).toBe(200)
  })

  it('honours a shorter per-account retention window', async () => {
    await db.prepare(
      `INSERT INTO chat_settings (user_id, config, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT(user_id) DO UPDATE SET config = excluded.config, updated_at = excluded.updated_at`,
    ).bind(USER, JSON.stringify({ notes: { trashRetentionDays: 7 } }), Date.now()).run()
    const note = await (await call('POST', '/', { title: 'Short', content: 'old' })).json() as { id: string }
    await call('DELETE', `/${note.id}`)
    const now = Date.now()
    await db.prepare('UPDATE notes SET deleted_at = ? WHERE id = ?').bind(now - 8 * 86_400_000, note.id).run()

    expect(await purgeExpiredNotesTrash(db, now, false)).toBe(1)
    expect((await call('GET', `/${note.id}`)).status).toBe(404)
  })
})

describe('title and front matter stay in step on every server write path', () => {
  const withSettings = (settings: Record<string, unknown>) => db.prepare(
    `INSERT INTO users (id, username, password_hash, login, settings, created_at, last_seen_at)
     VALUES (?1, ?2, 'hash', ?2, ?3, 1, 1)
     ON CONFLICT(id) DO UPDATE SET settings = excluded.settings`,
  ).bind(USER, USER, JSON.stringify(settings)).run()

  it('adopts a front matter title changed by a body patch', async () => {
    const note = await (await call('POST', '/', { title: 'Old', content: '---\ntitle: Old\n---\nbody' })).json() as { id: string }
    const patched = await call('PATCH', `/${note.id}`, { rev: 1, content: '---\ntitle: Declared\n---\nbody' })
    expect(patched.status).toBe(200)
    const body = await patched.json() as { title: string; content: string; rev: number }
    expect(body.title).toBe('Declared')
    expect(body.rev).toBe(2)
    expect((await (await call('GET', `/${note.id}`)).json() as { title: string }).title).toBe('Declared')
  })

  it('rewrites an existing front matter title on rename and leaves plain notes alone', async () => {
    const note = await (await call('POST', '/', { title: 'Old', content: '---\ntitle: Old\n---\nbody' })).json() as { id: string }
    const renamed = await (await call('PATCH', `/${note.id}`, { rev: 1, title: 'Renamed' })).json() as { title: string; content: string }
    expect(renamed.title).toBe('Renamed')
    expect(renamed.content).toBe('---\ntitle: Renamed\n---\nbody')

    const plain = await (await call('POST', '/', { title: 'Plain', content: 'just a body' })).json() as { id: string }
    const plainRenamed = await (await call('PATCH', `/${plain.id}`, { rev: 1, title: 'Still plain' })).json() as { title: string; content: string }
    expect(plainRenamed.title).toBe('Still plain')
    expect(plainRenamed.content).toBe('just a body')
  })

  it('does nothing in either direction when the switches are off', async () => {
    await withSettings({ notes: { syncTitleToFrontMatter: false, syncFrontMatterTitle: false } })
    const note = await (await call('POST', '/', { title: 'Old', content: '---\ntitle: Old\n---\nbody' })).json() as { id: string }
    const renamed = await (await call('PATCH', `/${note.id}`, { rev: 1, title: 'Renamed' })).json() as { title: string; content: string }
    expect(renamed.title).toBe('Renamed')
    expect(renamed.content).toBe('---\ntitle: Old\n---\nbody')

    const edited = await (await call('PATCH', `/${note.id}`, { rev: 2, content: '---\ntitle: From body\n---\nbody' })).json() as { title: string; content: string }
    expect(edited.title).toBe('Renamed')
    expect(edited.content).toBe('---\ntitle: From body\n---\nbody')
  })

  it('starts a note from its front matter title and syncs an explicit create title into it', async () => {
    const derived = await (await call('POST', '/', { content: '---\ntitle: From FM\n---\nbody' })).json() as { title: string; content: string }
    expect(derived.title).toBe('From FM')
    expect(derived.content).toBe('---\ntitle: From FM\n---\nbody')

    const explicit = await (await call('POST', '/', { title: 'Explicit', content: '---\ntitle: From FM\n---\nbody' })).json() as { title: string; content: string }
    expect(explicit.title).toBe('Explicit')
    expect(explicit.content).toBe('---\ntitle: Explicit\n---\nbody')
  })

  it('restores a version with its title and front matter kept consistent', async () => {
    const note = await (await call('POST', '/', { title: 'Live', content: 'live body' })).json() as { id: string }
    await db.prepare(
      `INSERT INTO note_versions (id, note_id, user_id, title, content, size, created_at)
       VALUES ('v-old', ?1, ?2, 'Snapshot', ?3, 10, 5)`,
    ).bind(note.id, USER, '---\ntitle: Snapshot\n---\nold body').run()
    const restored = await (await call('POST', `/${note.id}/versions/v-old/restore`, {})).json() as { title: string; content: string }
    expect(restored.title).toBe('Snapshot')
    expect(restored.content).toBe('---\ntitle: Snapshot\n---\nold body')

    await db.prepare(
      `INSERT INTO note_versions (id, note_id, user_id, title, content, size, created_at)
       VALUES ('v-mixed', ?1, ?2, 'Row title', ?3, 10, 6)`,
    ).bind(note.id, USER, '---\ntitle: Front title\n---\nolder body').run()
    const adopted = await (await call('POST', `/${note.id}/versions/v-mixed/restore`, {})).json() as { title: string; content: string }
    expect(adopted.title).toBe('Front title')
    expect(adopted.content).toBe('---\ntitle: Front title\n---\nolder body')
  })

  it('supports all six bookmark kinds, grouping, reorder, dangling state and purge survival', async () => {
    const note = await (await call('POST', '/', { title: 'Original', content: 'body' })).json() as { id: string }
    const folderId = 'f'.repeat(26)
    await db.prepare(
      `INSERT INTO folders (id, user_id, parent_id, name, icon, color, position, created_at, updated_at, deleted_at)
       VALUES (?1, ?2, NULL, 'Reading', NULL, NULL, 0, 1, 1, NULL)`,
    ).bind(folderId, USER).run()

    const noteBm = await call('POST', '/bookmarks', { kind: 'note', ref: `note:${note.id}`, title: '' })
    expect(noteBm.status).toBe(201)
    expect((await noteBm.json() as { bookmark: { title: string; kind: string } }).bookmark).toMatchObject({ kind: 'note', title: 'Original' })

    const heading = await call('POST', '/bookmarks', { kind: 'heading', ref: `heading:${note.id}#intro`, title: 'Intro', groupName: 'Reading', orderKey: '000000000002' })
    expect(heading.status).toBe(201)
    const block = await call('POST', '/bookmarks', { kind: 'block', ref: `block:${note.id}#^blk-1`, title: 'Block quote', groupName: 'Reading', orderKey: '000000000001' })
    expect(block.status).toBe(201)
    expect((await call('POST', '/bookmarks', { kind: 'search', ref: 'search: tag:foo ', title: 'tag:foo' })).status).toBe(201)
    const graph = await call('POST', '/bookmarks', { kind: 'graph', ref: `graph:${note.id}`, title: '' })
    expect(graph.status).toBe(201)
    expect((await graph.json() as { bookmark: { title: string } }).bookmark.title).toBe('Original')
    expect((await call('POST', '/bookmarks', { kind: 'folder', ref: `folder:${folderId}`, title: '' })).status).toBe(201)
    expect((await call('POST', '/bookmarks', { kind: 'note', ref: `note:${note.id}`, title: 'Duplicate' })).status).toBe(409)

    const listed = await (await call('GET', '/bookmarks')).json() as { bookmarks: Array<{ id: string; kind: string; title: string; groupName: string }> }
    expect(listed.bookmarks).toHaveLength(6)
    const reading = listed.bookmarks.filter((item) => item.groupName === 'Reading')
    expect(reading.map((item) => item.kind)).toEqual(['block', 'heading'])

    const blockBookmark = reading[0]!
    const patched = await (await call('PATCH', `/bookmarks/${blockBookmark.id}`, { title: 'Renamed block', groupName: 'Archive' })).json() as { bookmark: { title: string; groupName: string } }
    expect(patched.bookmark).toMatchObject({ title: 'Renamed block', groupName: 'Archive' })
    const reordered = await call('PATCH', '/bookmarks/reorder', { ids: [reading[1]!.id, blockBookmark.id] })
    expect(reordered.status).toBe(200)

    const noteBookmark = listed.bookmarks.find((item) => item.kind === 'note')!
    expect((await call('DELETE', `/bookmarks/${noteBookmark.id}`)).status).toBe(200)
    expect((await call('DELETE', `/bookmarks/${noteBookmark.id}`)).status).toBe(404)

    await call('DELETE', `/${note.id}`)
    const trashed = await (await call('GET', '/bookmarks')).json() as { bookmarks: Array<{ kind: string; available: boolean }> }
    for (const kind of ['heading', 'block', 'graph']) {
      expect(trashed.bookmarks.find((item) => item.kind === kind)?.available).toBe(false)
    }
    expect(trashed.bookmarks.find((item) => item.kind === 'search')?.available).toBe(true)
    expect(trashed.bookmarks.find((item) => item.kind === 'folder')?.available).toBe(true)
    await call('DELETE', `/${note.id}/purge`)
    expect((await (await call('GET', '/bookmarks')).json() as { bookmarks: unknown[] }).bookmarks).toHaveLength(5)
  })

  it('validates bookmark refs, isolates accounts and enforces the bookmark limit', async () => {
    const note = await (await call('POST', '/', { title: 'Mine', content: 'body' })).json() as { id: string }
    expect((await call('POST', '/bookmarks', { kind: 'bogus', ref: `note:${note.id}`, title: 'x' })).status).toBe(400)
    expect((await call('POST', '/bookmarks', { kind: 'heading', ref: `note:${note.id}`, title: 'x' })).status).toBe(400)
    expect((await call('POST', '/bookmarks', { kind: 'block', ref: `block:${note.id}#^bad id`, title: 'x' })).status).toBe(400)
    expect((await call('POST', '/bookmarks', { kind: 'search', ref: 'search:', title: 'x' })).status).toBe(400)
    expect((await call('POST', '/bookmarks', { kind: 'heading', ref: `heading:${note.id}#h`, title: '' })).status).toBe(400)

    const otherNote = 'zzzzzzzzzzzzzzzzzzzzzzzzzz'
    await db.prepare(
      `INSERT INTO notes (id, user_id, folder_id, title, content, excerpt, rev, word_count, char_count,
         is_pinned, is_starred, is_archived, position, content_hash, created_at, updated_at, deleted_at)
       VALUES (?1, 'other-user', NULL, 'Other', 'body', '', 1, 1, 4, 0, 0, 0, 0, 'hash', 1, 1, NULL)`,
    ).bind(otherNote).run()
    expect((await call('POST', '/bookmarks', { kind: 'note', ref: `note:${otherNote}`, title: 'Other' })).status).toBe(404)
    await db.prepare(
      `INSERT INTO note_bookmarks (id, user_id, kind, ref, title, group_name, order_key, created_at)
       VALUES ('gggggggggggggggggggggggggg', 'other-user', 'search', 'search:secret', 'secret', '', '1', 1)`,
    ).run()
    expect((await call('DELETE', '/bookmarks/gggggggggggggggggggggggggg')).status).toBe(404)
    expect((await (await call('GET', '/bookmarks')).json() as { bookmarks: unknown[] }).bookmarks).toHaveLength(0)

    for (let index = 0; index < 500; index++) {
      await db.prepare(
        `INSERT INTO note_bookmarks (id, user_id, kind, ref, title, group_name, order_key, created_at)
         VALUES (?1, ?2, 'search', ?3, 's', '', ?4, 1)`,
      ).bind(`bm${String(index).padStart(24, '0')}`, USER, `search:q${index}`, String(index)).run()
    }
    expect((await call('POST', '/bookmarks', { kind: 'search', ref: 'search:overflow', title: 'overflow' })).status).toBe(400)
  })


  it('saves property views, compiles filters/sorts and paginates without leaking bodies', async () => {
    const make = async (title: string, content: string) => (await (await call('POST', '/', { title, content })).json() as { id: string }).id
    const openA = await make('Alpha', '---\nstatus: open\npriority: 2\ntags: [work]\n---\nbody a')
    const openB = await make('Beta', '---\nstatus: open\npriority: 10\ntags: [life]\n---\nbody b')
    const done = await make('Gamma', '---\nstatus: done\npriority: 5\n---\nbody c')
    const empty = await make('Delta', '---\nstatus: \n---\nbody d')
    const trashed = await make('Trash', '---\nstatus: open\n---\nbody t')
    await call('DELETE', `/${trashed}`)
    await db.prepare(
      `INSERT INTO notes (id, user_id, folder_id, title, content, excerpt, rev, word_count, char_count,
         is_pinned, is_starred, is_archived, position, content_hash, created_at, updated_at, deleted_at, is_encrypted)
       VALUES ('encddddddddddddddddddddddd', ?1, NULL, 'Secret', '', '', 1, 0, 0, 0, 0, 0, 0, 'h', 1, 1, NULL, 1)`,
    ).bind(USER).run()

    const config = {
      columns: ['status', 'priority'],
      filters: { and: [
        { key: 'status', op: 'eq', value: 'open' },
        { key: 'priority', op: 'gte', value: 2 },
      ] },
      sort: [{ key: 'priority', dir: 'asc' }],
      groupBy: { key: 'status', dir: 'asc' },
    }
    const createdRes = await call('POST', '/views', { name: 'Open work', config })
    expect(createdRes.status).toBe(201)
    const created = await createdRes.json() as { view: { id: string; name: string; config: typeof config } }
    expect(created.view.config).toEqual(config)

    const all = await (await call('GET', '/views')).json() as { views: Array<{ id: string; name: string }> }
    expect(all.views.map((view) => view.name)).toEqual(['Open work'])

    const first = await (await call('GET', `/views/${created.view.id}/rows?limit=1`)).json() as { rows: Array<{ note: Record<string, unknown>; properties: Record<string, unknown> }>; nextCursor: string | null }
    expect(first.rows).toHaveLength(1)
    expect(first.rows[0]?.properties.status).toBe('open')
    expect('content' in (first.rows[0]?.note ?? {})).toBe(false)
    expect(first.nextCursor).toBeTruthy()
    const second = await (await call('GET', `/views/${created.view.id}/rows?limit=1&cursor=${encodeURIComponent(first.nextCursor!)}`)).json() as typeof first
    expect(second.rows).toHaveLength(1)
    expect(second.nextCursor).toBeNull()
    expect(new Set([...first.rows, ...second.rows].map((row) => (row.note as { id: string }).id))).toEqual(new Set([openA, openB]))

    const tagView = await (await call('POST', '/views', { name: 'Work', config: {
      columns: ['status'], filters: { and: [{ key: 'tags', op: 'tagHas', value: 'work' }, { key: 'status', op: 'notEmpty' }], sort: [] },
    } })).json() as { view: { id: string } }
    const tagRows = await (await call('GET', `/views/${tagView.view.id}/rows`)).json() as { rows: Array<{ note: { id: string } }> }
    expect(tagRows.rows.map((row) => row.note.id)).toEqual([openA])

    const emptyView = await (await call('POST', '/views', { name: 'Empty', config: {
      columns: ['status'], filters: { or: [{ key: 'status', op: 'isEmpty' }, { not: { key: 'status', op: 'eq', value: 'open' } }] },
    } })).json() as { view: { id: string } }
    const emptyRows = await (await call('GET', `/views/${emptyView.view.id}/rows`)).json() as { rows: Array<{ note: { id: string } }> }
    expect(emptyRows.rows.map((row) => row.note.id).sort()).toEqual([done, empty].sort())

    const patched = await call('PATCH', `/views/${created.view.id}`, { name: 'Renamed', config: { columns: ['status'] } })
    expect(patched.status).toBe(200)
    expect((await (await call('GET', '/views')).json() as { views: Array<{ name: string }> }).views[0]?.name).toBe('Renamed')
    expect((await call('DELETE', `/views/${created.view.id}`)).status).toBe(200)
    expect((await call('DELETE', `/views/${created.view.id}`)).status).toBe(404)
    expect((await call('POST', '/views', { name: 'Bad', config: { columns: [], filters: { key: 'x', op: 'drop table', value: 1 } } })).status).toBe(400)
    expect((await call('POST', '/views', { name: 'Bad', config: { columns: [], extra: true } })).status).toBe(400)
  })

  it('manages property keys, enqueues background rewrites and isolates accounts', async () => {
    const note = await (await call('POST', '/', { title: 'Note', content: '---\nstatus: open\npriority: 2\n---\nbody' })).json() as { id: string; rev: number }
    const keys = await (await call('GET', '/property-keys')).json() as { keys: Array<{ key: string; keyKey: string; count: number }> }
    expect(keys.keys.map((entry) => entry.keyKey).sort()).toEqual(['priority', 'status'])

    const prefRes = await call('PATCH', '/property-keys', { key: 'Status', hidden: true, alias: 'Status Label', orderKey: '001' })
    expect(prefRes.status).toBe(200)
    const afterPref = await (await call('GET', '/property-keys')).json() as { keys: Array<{ keyKey: string; hidden: boolean; alias: string; orderKey: string }> }
    expect(afterPref.keys[0]).toMatchObject({ keyKey: 'status', hidden: true, alias: 'Status Label', orderKey: '001' })

    const rename = await call('POST', '/property-keys/rename', { from: 'status', to: 'state' })
    expect(rename.status).toBe(202)
    const queue = await db.prepare(`SELECT kind, old_value, new_value FROM rewrite_queue WHERE user_id = ?1`).bind(USER).all<{ kind: string; old_value: string; new_value: string }>()
    expect(queue.results).toEqual([{ kind: 'property-rename', old_value: 'status', new_value: 'state' }])

    const outcome = await rewritePropertyInNotes(db, false, USER, 'status', 'state', 200)
    expect(outcome).toEqual({ rewritten: 1, remaining: 0 })
    const updated = await (await call('GET', `/${note.id}`)).json() as { content: string; rev: number }
    expect(updated.content).toContain('state: open')
    expect(updated.content).not.toContain('status: open')
    expect(updated.rev).toBe(note.rev + 1)
    const props = await db.prepare(`SELECT key_key FROM note_properties WHERE user_id = ?1 AND note_id = ?2`).bind(USER, note.id).all<{ key_key: string }>()
    expect(props.results.map((row) => row.key_key)).toContain('state')

    const remove = await call('POST', '/property-keys/delete', { key: 'priority' })
    expect(remove.status).toBe(202)
    await rewritePropertyInNotes(db, false, USER, 'priority', null, 200)
    const deleted = await (await call('GET', `/${note.id}`)).json() as { content: string }
    expect(deleted.content).not.toContain('priority:')
    expect((await call('POST', '/property-keys/rename', { from: 'title', to: 'name' })).status).toBe(400)

    await db.prepare(`INSERT INTO note_views (id, user_id, name, config_json, order_key, created_at, updated_at) VALUES ('vvvvvvvvvvvvvvvvvvvvvvvvvv', 'other-user', 'Other', '{"columns":[]}', '1', 1, 1)`).run()
    expect((await call('GET', '/views/vvvvvvvvvvvvvvvvvvvvvvvvvv/rows')).status).toBe(404)
    expect((await call('PATCH', '/views/vvvvvvvvvvvvvvvvvvvvvvvvvv', { name: 'Hack' })).status).toBe(404)
    expect((await call('DELETE', '/views/vvvvvvvvvvvvvvvvvvvvvvvvvv')).status).toBe(404)
  })

})
