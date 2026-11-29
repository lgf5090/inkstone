/// <reference types="node" />
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { diffRows, type DataDiffInput } from './data-diff'

function input(overrides: Partial<DataDiffInput> = {}): DataDiffInput {
  return {
    table: 'items',
    keyColumns: ['id'],
    sourceColumns: ['id', 'name', 'note'],
    sourceRows: [[1, 'new', null]],
    targetColumns: ['id', 'name', 'note'],
    targetRows: [[1, 'old', null]],
    ...overrides,
  }
}

describe('data diff key safety', () => {
  it('rejects duplicate source keys before generating any row statements', () => {
    expect(() => diffRows(input({
      sourceRows: [[1, 'first', null], [1, 'second', 'other']],
      targetRows: [],
    }))).toThrow(/key.*unique/i)
  })

  it('rejects duplicate target keys instead of updating or deleting multiple rows', () => {
    expect(() => diffRows(input({
      targetRows: [[1, 'old', null], [1, 'duplicate', 'other']],
    }))).toThrow(/key.*unique/i)
  })

  it('rejects missing key columns instead of returning an unsafe empty diff', () => {
    expect(() => diffRows(input({ keyColumns: ['missing'] }))).toThrow(/key column/i)
  })

  it('guards updates and deletes with the complete compared target row', () => {
    const result = diffRows(input({
      sourceRows: [[1, 'new', null], [3, 'added', 'inserted']],
      targetRows: [[1, 'old', null], [2, 'gone', 'keep']],
    }))

    expect(result.updates).toEqual([
      `UPDATE "items" SET "name" = 'new' WHERE "id" = 1 COLLATE BINARY AND "name" = 'old' COLLATE BINARY AND "note" IS NULL;`,
    ])
    expect(result.deletes).toEqual([
      `DELETE FROM "items" WHERE "id" = 2 COLLATE BINARY AND "name" = 'gone' COLLATE BINARY AND "note" = 'keep' COLLATE BINARY;`,
    ])
    expect(result.inserts).toEqual([
      `INSERT INTO "items" ("id", "name", "note") VALUES (3, 'added', 'inserted');`,
    ])
  })

  it('does not overwrite a concurrent case-only change in a NOCASE column', () => {
    const result = diffRows(input())
    const db = new DatabaseSync(':memory:')
    try {
      db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT COLLATE NOCASE, note TEXT)')
      db.exec("INSERT INTO items VALUES (1, 'old', NULL)")
      db.exec("UPDATE items SET name = 'OLD' WHERE id = 1")
      db.exec(result.updates[0]!)
      expect(db.prepare('SELECT name FROM items WHERE id = 1').get()).toEqual({ name: 'OLD' })
    } finally {
      db.close()
    }
  })
})
