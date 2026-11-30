// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import {
  DEVELOPMENT_GITHUB_EXTRA_MIGRATIONS,
  DEVELOPMENT_GITHUB_REQUIRED_COLUMNS,
  DEVELOPMENT_GITHUB_REQUIRED_INDEXES,
  DEVELOPMENT_GITHUB_REQUIRED_TABLES,
  DEVELOPMENT_GITHUB_SCHEMA_STATEMENTS,
} from '../src/worker/development/github/schema'

describe('development github schema', () => {
  it('creates every required table, index and column', () => {
    const sqlite = new DatabaseSync(':memory:')
    for (const statement of DEVELOPMENT_GITHUB_SCHEMA_STATEMENTS) sqlite.exec(statement)
    for (const statement of DEVELOPMENT_GITHUB_EXTRA_MIGRATIONS) sqlite.exec(statement)

    const tables = new Set((sqlite.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>).map((row) => row.name))
    for (const table of DEVELOPMENT_GITHUB_REQUIRED_TABLES) expect(tables.has(table), table).toBe(true)

    const indexes = new Set((sqlite.prepare(`SELECT name FROM sqlite_master WHERE type = 'index'`).all() as Array<{ name: string }>).map((row) => row.name))
    for (const index of DEVELOPMENT_GITHUB_REQUIRED_INDEXES) expect(indexes.has(index), index).toBe(true)

    for (const [table, columns] of Object.entries(DEVELOPMENT_GITHUB_REQUIRED_COLUMNS)) {
      const actual = new Set((sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((row) => row.name))
      for (const column of columns) expect(actual.has(column), `${table}.${column}`).toBe(true)
    }
    sqlite.close()
  })

  it('backfills gist search text and keeps the FTS index in sync', () => {
    const sqlite = new DatabaseSync(':memory:')
    for (const statement of DEVELOPMENT_GITHUB_SCHEMA_STATEMENTS) sqlite.exec(statement)
    sqlite.prepare(`INSERT INTO development_github_gists
      (user_id, id, description, url, data_json, tag_ids, pinned, favorited, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run('user', 'abcdef12', 'old', '', '{"files":[]}', '[]', 0, 0, '', 1, 1)
    for (const statement of DEVELOPMENT_GITHUB_EXTRA_MIGRATIONS) sqlite.exec(statement)
    const row = sqlite.prepare('SELECT search_text FROM development_github_gists WHERE id = ?').get('abcdef12') as { search_text: string }
    expect(row.search_text).toContain('old')
    const found = sqlite.prepare('SELECT id FROM development_github_gists_fts WHERE development_github_gists_fts MATCH ?').all('old') as Array<{ id: string }>
    expect(found.map((entry) => entry.id)).toEqual(['abcdef12'])
    sqlite.exec("UPDATE development_github_gists SET description = 'new', search_text = 'new' WHERE id = 'abcdef12'")
    expect((sqlite.prepare('SELECT id FROM development_github_gists_fts WHERE development_github_gists_fts MATCH ?').all('old') as unknown[])).toEqual([])
    expect((sqlite.prepare('SELECT id FROM development_github_gists_fts WHERE development_github_gists_fts MATCH ?').all('new') as unknown[])).toHaveLength(1)
    sqlite.close()
  })

  it('is idempotent', () => {
    const sqlite = new DatabaseSync(':memory:')
    for (const statement of DEVELOPMENT_GITHUB_SCHEMA_STATEMENTS) sqlite.exec(statement)
    for (const statement of DEVELOPMENT_GITHUB_SCHEMA_STATEMENTS) sqlite.exec(statement)
    for (const statement of DEVELOPMENT_GITHUB_EXTRA_MIGRATIONS) sqlite.exec(statement)
    sqlite.close()
  })
})
