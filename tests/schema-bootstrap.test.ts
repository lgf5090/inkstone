// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { createSchema } from '../src/worker/db/schema-required'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema-statements'
import { makeD1 } from './doubles/d1-sqlite'

function schemaShape(sqlite: DatabaseSync) {
  const columns = (table: string) => sqlite.prepare(`PRAGMA table_info(${table})`).all().map((row) => (row as { name: string }).name)
  const indexes = (table: string) => sqlite.prepare(`PRAGMA index_list(${table})`).all()
    .map((row) => (row as { name: string }).name)
    .filter((name) => !name.startsWith('sqlite_autoindex_'))
    .sort()
  return {
    columns: {
      note_bookmarks: columns('note_bookmarks'),
      note_views: columns('note_views'),
      note_property_prefs: columns('note_property_prefs'),
      mcp_operations: columns('mcp_operations'),
    },
    indexes: {
      note_bookmarks: indexes('note_bookmarks'),
      note_views: indexes('note_views'),
      note_property_prefs: indexes('note_property_prefs'),
    },
  }
}

describe('production schema bootstrap', () => {
  it('creates a fresh database through createSchema and records bookmark and view migrations', async () => {
    const sqlite = new DatabaseSync(':memory:')
    await expect(createSchema(makeD1(sqlite))).resolves.toMatchObject({ ftsEnabled: expect.any(Boolean) })
    const shape = schemaShape(sqlite)
    expect(shape.columns.note_bookmarks).toEqual(['id', 'user_id', 'kind', 'ref', 'title', 'group_name', 'order_key', 'created_at'])
    expect(shape.indexes.note_bookmarks).toEqual(['idx_note_bookmarks_ref', 'idx_note_bookmarks_user'])
    const applied = sqlite.prepare('SELECT version FROM schema_migrations WHERE version IN (636, 637) ORDER BY version').all() as Array<{ version: number }>
    expect(applied.map((row) => row.version)).toEqual([636, 637])
  })

  it('converges an existing database to the same bookmark and view shape', async () => {
    const fresh = new DatabaseSync(':memory:')
    await createSchema(makeD1(fresh))

    const upgrading = new DatabaseSync(':memory:')
    for (const statement of SCHEMA_STATEMENTS) upgrading.exec(statement)
    upgrading.exec('DROP TABLE note_bookmarks; DROP TABLE note_views; DROP TABLE note_property_prefs')
    await createSchema(makeD1(upgrading))

    expect(schemaShape(upgrading)).toEqual(schemaShape(fresh))
  })
})