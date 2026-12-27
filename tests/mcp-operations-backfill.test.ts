// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it } from 'vitest'
import { applyMigrations } from '../src/worker/db/schema-migrations'
import { createSchema } from '../src/worker/db/schema-required'
import { makeD1 } from './doubles/d1-sqlite'

const USER = 'user-cache'

let sqlite: DatabaseSync
let db: D1Database

function addNote(id: string, encrypted: number): void {
  sqlite.prepare(
    `INSERT INTO notes (id, user_id, title, title_key, content, excerpt, rev, word_count, char_count,
       is_pinned, is_starred, is_archived, is_encrypted, position, content_hash, created_at, updated_at, deleted_at)
     VALUES (?, ?, ?, ?, 'body', '', 1, 1, 4, 0, 0, 0, ?, 0, 'hash', 1, 1, NULL)`,
  ).run(id, USER, id, id, encrypted)
}

function addOperation(operationId: string, responseJson: string): void {
  sqlite.prepare(
    `INSERT INTO mcp_operations (user_id, operation_id, tool, request_hash, response_json, created_at)
     VALUES (?, ?, 'create_note', 'hash', ?, 1)`,
  ).run(USER, operationId, responseJson)
}

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:')
  db = makeD1(sqlite)
  await createSchema(db)
  sqlite.prepare('DELETE FROM schema_migrations WHERE version = 638').run()
  addNote('n-plain', 0)
  addNote('n-sealed', 1)
})

describe('migration 638 cleans legacy MCP operation caches', () => {
  it('backfills note ids, drops orphan or malformed rows, and removes caches for sealed notes', async () => {
    addOperation('op-top-level', JSON.stringify({ id: 'n-plain', title: 'Plain' }))
    addOperation('op-nested', JSON.stringify({ note: { id: 'n-plain', title: 'Plain' } }))
    addOperation('op-sealed', JSON.stringify({ id: 'n-sealed', title: 'Secret' }))
    addOperation('op-missing', JSON.stringify({ id: 'n-deleted', title: 'Gone' }))
    addOperation('op-empty', JSON.stringify({ title: 'No id' }))
    addOperation('op-malformed', 'not json')

    await applyMigrations(db)

    const remaining = sqlite.prepare(
      'SELECT operation_id, note_id FROM mcp_operations WHERE user_id = ? ORDER BY operation_id',
    ).all(USER) as Array<{ operation_id: string; note_id: string }>
    expect(remaining).toEqual([
      { operation_id: 'op-nested', note_id: 'n-plain' },
      { operation_id: 'op-top-level', note_id: 'n-plain' },
    ])
    const recorded = sqlite.prepare('SELECT version FROM schema_migrations WHERE version = 638').get()
    expect(recorded).toEqual({ version: 638 })
  })
})