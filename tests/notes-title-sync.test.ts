import { DatabaseSync } from 'node:sqlite'
import type { ExecutionContext as HonoExecutionContext } from 'hono'
import { beforeEach, describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { Env } from '../src/worker/env'
import { createMcpNote, editMcpNote, type McpWriteContext } from '../src/worker/mcp/writes'
import { updateMcpNoteProperties } from '../src/worker/mcp/mcp-library-notes'
import { makeD1 } from './doubles/d1-sqlite'

const USER = 'user-title-sync'

let sqlite: DatabaseSync
let context: McpWriteContext

const executionCtx: HonoExecutionContext = {
  waitUntil: () => {},
  passThroughOnException: () => {},
  props: {},
}

const setTitleSettings = (notes: { syncTitleToFrontMatter?: boolean; syncFrontMatterTitle?: boolean }) => {
  sqlite.prepare(
    `INSERT INTO users (id, username, password_hash, login, settings, created_at, last_seen_at)
     VALUES (?, ?, 'hash', ?, ?, 1, 1)
     ON CONFLICT(id) DO UPDATE SET settings = excluded.settings`,
  ).run(USER, USER, USER, JSON.stringify({ notes }))
}

const seedNote = (id: string, title: string, content: string) => {
  sqlite.prepare(
    `INSERT INTO notes (id, user_id, title, title_key, content, excerpt, rev, word_count, char_count,
       is_pinned, is_starred, is_archived, position, content_hash, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, '', 1, 1, 4, 0, 0, 0, 0, 'seed-hash', 1, 1, NULL)`,
  ).run(id, USER, title, title.toLowerCase(), content)
}

const stored = (id: string) => sqlite.prepare('SELECT title, content, rev FROM notes WHERE id = ?').get(id) as {
  title: string
  content: string
  rev: number
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(SCHEMA_STATEMENTS.join(';'))
  context = {
    env: { DB: makeD1(sqlite) } as unknown as Env,
    userId: USER,
    ftsEnabled: false,
    executionCtx: executionCtx as ExecutionContext,
  }
})

describe('MCP writes follow the same title/front matter rule', () => {
  it('adopts a front matter title changed by edit_note and by a properties update', async () => {
    seedNote('n1', 'Old', '---\ntitle: Old\n---\nbody')
    const edited = await editMcpNote(context, {
      operationId: 'op-edit-0001',
      noteId: 'n1',
      expectedRev: 1,
      operation: 'replace_all',
      text: '---\ntitle: Declared\n---\nbody',
    })
    expect(edited.title).toBe('Declared')
    expect(stored('n1')).toMatchObject({ title: 'Declared', rev: 2 })

    const updated = await updateMcpNoteProperties(context, {
      operationId: 'op-props-0002',
      noteId: 'n1',
      expectedRev: 2,
      properties: { title: 'From properties' },
      mode: 'merge',
    })
    expect(updated.title).toBe('From properties')
    expect(stored('n1')).toMatchObject({ title: 'From properties', rev: 3 })
  })

  it('rewrites the front matter title when edit_note renames a note', async () => {
    seedNote('n1', 'Old', '---\ntitle: Old\n---\nbody')
    const renamed = await editMcpNote(context, {
      operationId: 'op-rename-0001',
      noteId: 'n1',
      expectedRev: 1,
      operation: 'replace_all',
      text: '---\ntitle: Old\n---\nbody',
      title: 'Renamed',
    })
    expect(renamed.title).toBe('Renamed')
    expect(stored('n1').content).toBe('---\ntitle: Renamed\n---\nbody')
  })

  it('syncs an explicit create title into existing front matter and derives a missing one', async () => {
    const createdId = '01hzzzzzzzzzzzzzzzzzzzzz01'
    const derivedId = '01hzzzzzzzzzzzzzzzzzzzzz02'
    const created = await createMcpNote(context, {
      operationId: 'op-create-0001',
      noteId: createdId,
      title: 'Explicit',
      content: '---\ntitle: From FM\n---\nbody',
    })
    expect(created.title).toBe('Explicit')
    expect(stored(createdId).content).toBe('---\ntitle: Explicit\n---\nbody')

    const derived = await createMcpNote(context, {
      operationId: 'op-create-0002',
      noteId: derivedId,
      content: '---\ntitle: From FM\n---\nbody',
    })
    expect(derived.title).toBe('From FM')
  })

  it('leaves both sides alone when the settings disable the coupling', async () => {
    setTitleSettings({ syncTitleToFrontMatter: false, syncFrontMatterTitle: false })
    seedNote('n1', 'Old', '---\ntitle: Old\n---\nbody')
    const renamed = await editMcpNote(context, {
      operationId: 'op-off-0001',
      noteId: 'n1',
      expectedRev: 1,
      operation: 'replace_all',
      text: '---\ntitle: Old\n---\nbody',
      title: 'Renamed',
    })
    expect(renamed.title).toBe('Renamed')
    expect(stored('n1').content).toBe('---\ntitle: Old\n---\nbody')

    const edited = await editMcpNote(context, {
      operationId: 'op-off-0002',
      noteId: 'n1',
      expectedRev: 2,
      operation: 'replace_all',
      text: '---\ntitle: From body\n---\nbody',
    })
    expect(edited.title).toBe('Renamed')
    expect(stored('n1').content).toBe('---\ntitle: From body\n---\nbody')
  })
})