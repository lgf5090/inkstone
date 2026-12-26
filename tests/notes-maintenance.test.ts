// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SCHEMA_MIGRATIONS, SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { setLogLevel } from '../src/worker/lib/logger'
import { purgeExpiredMcpOperations } from '../src/worker/mcp/operations'
import { purgeExpiredNotesTrash } from '../src/worker/notes/notes-purge'
import { makeD1 } from './doubles/d1-sqlite'

const MINE = 'user-a'
const OTHER = 'user-b'

let sqlite: DatabaseSync
let db: D1Database

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(SCHEMA_STATEMENTS.join(';'))
  db = makeD1(sqlite)
})

afterEach(() => {
  setLogLevel(undefined)
  vi.restoreAllMocks()
})

function plan(sql: string, ...params: Array<string | number>): string {
  return sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params)
    .map((row) => String((row as { detail: unknown }).detail))
    .join('\n')
}

describe('mcp_operations note index', () => {
  it('spends one migration on the note_id column and another on its indexes', () => {
    const column = SCHEMA_MIGRATIONS.find((migration) =>
      migration.statements.some((text) => /mcp_operations ADD COLUMN note_id/.test(text)))
    expect(column?.version).toBe(634)
    expect(column?.skipIfColumnExists).toEqual({ table: 'mcp_operations', column: 'note_id' })
    const index = SCHEMA_MIGRATIONS.find((migration) =>
      migration.statements.some((text) => /idx_mcp_operations_user_note/.test(text)))
    expect(index?.version).toBe(635)
    expect(index?.statements.join('\n')).toContain('idx_mcp_operations_user_created')
  })

  it('answers the note purge delete from the (user_id, note_id) index', () => {
    const detail = plan(
      `DELETE FROM mcp_operations WHERE user_id = ?1 AND note_id IN (SELECT value FROM json_each(?2))`,
      MINE,
      JSON.stringify(['note-1']),
    )
    expect(detail).toContain('idx_mcp_operations_user_note')
  })

  it('answers the retention delete from the (user_id, created_at) index', () => {
    const detail = plan(
      `DELETE FROM mcp_operations WHERE rowid IN (
         SELECT rowid FROM mcp_operations
          WHERE user_id = ?1 AND created_at < ?2
          ORDER BY created_at, rowid LIMIT ?3
       )`,
      MINE,
      100,
      10,
    )
    expect(detail).toContain('idx_mcp_operations_user_created')
  })
})

describe('purgeExpiredMcpOperations', () => {
  it('removes expired rows per account and leaves fresh ones alone', async () => {
    const insert = sqlite.prepare(
      `INSERT INTO mcp_operations (user_id, operation_id, tool, request_hash, response_json, note_id, created_at)
       VALUES (?, ?, 'edit_note', 'h', '{}', ?, ?)`,
    )
    insert.run(MINE, 'mine-old-1', 'note-1', 1)
    insert.run(MINE, 'mine-old-2', 'note-1', 2)
    insert.run(MINE, 'mine-fresh', 'note-1', Date.now())
    insert.run(OTHER, 'other-old', 'note-2', 3)
    insert.run(OTHER, 'other-fresh', 'note-2', Date.now())

    const removed = await purgeExpiredMcpOperations(db, 24 * 60 * 60 * 1000, 10)

    expect(removed).toBe(3)
    expect(sqlite.prepare('SELECT operation_id FROM mcp_operations ORDER BY operation_id').all()
      .map((row) => String((row as { operation_id: unknown }).operation_id)))
      .toEqual(['mine-fresh', 'other-fresh'])
  })

  it('caps one call at the requested limit', async () => {
    const insert = sqlite.prepare(
      `INSERT INTO mcp_operations (user_id, operation_id, tool, request_hash, response_json, note_id, created_at)
       VALUES (?, ?, 'edit_note', 'h', '{}', NULL, ?)`,
    )
    for (let index = 0; index < 5; index++) insert.run(MINE, `old-${index}`, 1 + index)

    expect(await purgeExpiredMcpOperations(db, 1000, 2)).toBe(2)
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM mcp_operations').get()).toEqual({ n: 3 })
  })
})

describe('purgeExpiredNotesTrash observability', () => {
  it('logs purged count, pages, owners and duration once the sweep finishes', async () => {
    setLogLevel('info')
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const now = Date.now()
    sqlite.prepare(
      `INSERT INTO notes (id, user_id, title, title_key, content, rev, created_at, updated_at, deleted_at)
       VALUES ('old-note', ?, 'Old', 'Old', 'body', 1, 1, 1, ?)`,
    ).run(MINE, now - 31 * 86_400_000)

    expect(await purgeExpiredNotesTrash(db, now, false)).toBe(1)

    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM notes').get()).toEqual({ n: 0 })
    const line = info.mock.calls.map((args) => args.join(' ')).find((text) => text.includes('retention sweep finished')) ?? ''
    expect(line).toContain('[notes/trash]')
    expect(line).toContain('"purged":1')
    expect(line).toContain('"pages":1')
    expect(line).toContain('"owners":1')
    expect(line).toMatch(/"durationMs":\d+/)
  })
})