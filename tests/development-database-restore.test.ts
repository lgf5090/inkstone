// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QueryResult } from '../src/shared/development/database/types'
import { parseCreateTable } from '../src/client/features/development/database/schema-parse'
import type { StudioDriver } from '../src/client/features/development/database/drivers'
import { exportFilename, selectExportRows, toJson } from '../src/client/features/development/database/export-utils'
import {
  buildJsonImportStatements,
  DEFAULT_IMPORT_BUDGET,
  executeDataStatements,
  parseJsonImport,
  parseSqlRestore,
  prepareSqlRestoreStatements,
} from '../src/client/features/development/database/transfer-ops'

const emptyResult: QueryResult = { columns: [], rows: [], durationMs: 0 }
const databases: DatabaseSync[] = []

afterEach(() => {
  for (const database of databases.splice(0)) database.close()
})

function sqliteDriver(database: DatabaseSync): StudioDriver {
  return {
    type: 'sqlite',
    label: 'sqlite-test',
    query: async () => emptyResult,
    transaction: async (statements, options) => {
      const foreignKeysOff = options?.foreignKeysOff === true
      if (foreignKeysOff) database.exec('PRAGMA foreign_keys = OFF')
      database.exec('BEGIN')
      try {
        for (const statement of statements) database.exec(statement.sql)
        database.exec('COMMIT')
      } catch (error) {
        database.exec('ROLLBACK')
        throw error
      } finally {
        if (foreignKeysOff) database.exec('PRAGMA foreign_keys = ON')
      }
    },
    isDirty: () => false,
    markSaved: () => undefined,
    close: () => undefined,
  }
}

function driver(query: StudioDriver['query'], transaction?: StudioDriver['transaction']): StudioDriver {
  return {
    type: 'sqlite',
    label: 'test',
    query,
    transaction: transaction ?? (async () => undefined),
    isDirty: () => false,
    markSaved: () => undefined,
    close: () => undefined,
  }
}

function table(sql: string) {
  const parsed = parseCreateTable(sql)
  if (!parsed) throw new Error(`could not parse ${sql}`)
  return parsed
}

describe('SQL restore planning', () => {
  it('parses bounded statements, keeps trigger bodies intact, and identifies dangerous operations', () => {
    const plan = parseSqlRestore(`\uFEFFBEGIN;
      CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT);
      CREATE TRIGGER items_audit AFTER INSERT ON items BEGIN
        INSERT INTO audit VALUES (NEW.id);
        INSERT INTO audit VALUES (NEW.id);
      END;
      DROP TABLE old_items;
      COMMIT;`)
    expect(plan.statements).toHaveLength(5)
    expect(plan.statements[2]?.sql).toContain('INSERT INTO audit VALUES (NEW.id);\n        INSERT INTO audit')
    expect(plan.dangerousIndexes).toEqual([3])
    expect(plan.bytes).toBeGreaterThan(0)
  })

  it('keeps original file positions when comment-only statements are omitted', () => {
    const plan = parseSqlRestore('SELECT 0; -- standalone comment\n; DROP TABLE old_items;')
    expect(plan.sourceIndexes).toEqual([0, 2])
    expect(plan.dangerousIndexes).toEqual([2])
    expect(prepareSqlRestoreStatements(plan).sourceIndexes).toEqual([0, 2])
  })

  it('rejects unclosed SQL and enforces byte and statement budgets before execution', () => {
    expect(() => parseSqlRestore("SELECT 'unterminated")).toThrow(/unterminated/i)
    expect(() => parseSqlRestore('SELECT 1;', { maxBytes: 2 })).toThrow(/byte budget/i)
    expect(() => parseSqlRestore('SELECT 1; SELECT 2;', { maxStatements: 1 })).toThrow(/statement budget/i)
    expect(() => parseSqlRestore('-- only a comment')).toThrow(/no statements/i)
  })

  it('removes dump transaction wrappers and foreign-key toggles for an atomic restore', () => {
    const plan = parseSqlRestore(`PRAGMA foreign_keys = OFF;
      BEGIN;
      CREATE TABLE t (id INTEGER PRIMARY KEY);
      INSERT INTO t VALUES (1);
      COMMIT;
      PRAGMA foreign_keys = ON;`)
    const prepared = prepareSqlRestoreStatements(plan)
    expect(prepared.statements.map((statement) => statement.sql)).toEqual([
      'CREATE TABLE t (id INTEGER PRIMARY KEY);',
      'INSERT INTO t VALUES (1);',
    ])
    expect(prepared.sourceIndexes).toEqual([2, 3])
    expect(() => prepareSqlRestoreStatements(parseSqlRestore('BEGIN; SELECT 1; ROLLBACK;'))).toThrow(/rollback/i)
  })
})

describe('bounded data statement execution', () => {
  it('runs a restore in one transaction and disables foreign keys only for that transaction', async () => {
    const transaction = vi.fn(async () => undefined)
    const query = vi.fn(async () => emptyResult)
    const prepared = prepareSqlRestoreStatements(parseSqlRestore('CREATE TABLE t (id INTEGER); INSERT INTO t VALUES (1);'))
    const outcome = await executeDataStatements(driver(query, transaction), prepared.statements, { mode: 'transaction', foreignKeysOff: true, sourceIndexes: prepared.sourceIndexes })
    expect(transaction).toHaveBeenCalledWith(prepared.statements, { confirmProduction: true, foreignKeysOff: true })
    expect(query).not.toHaveBeenCalled()
    expect(outcome).toMatchObject({ completed: 2, cancelled: false, committed: true, failures: [] })
  })

  it('rejects an oversized transaction before the driver can commit it', async () => {
    const transaction = vi.fn(async () => undefined)
    const statements = Array.from({ length: 501 }, (_, index) => ({ sql: `SELECT ${index}` }))
    await expect(executeDataStatements(driver(async () => emptyResult, transaction), statements, { mode: 'transaction' }))
      .rejects.toThrow(/500/)
    expect(transaction).not.toHaveBeenCalled()
  })

  it('stops a batch at the exact failure position and retains earlier results', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('FAIL')) throw new Error('constraint failed')
      return { columns: ['value'], rows: [[sql]], durationMs: 3, rowsAffected: 1 }
    })
    const prepared = prepareSqlRestoreStatements(parseSqlRestore('BEGIN; SELECT 1; SELECT FAIL; SELECT 3; COMMIT;'))
    const outcome = await executeDataStatements(driver(query), prepared.statements, { mode: 'batch', sourceIndexes: prepared.sourceIndexes })
    expect(query).toHaveBeenCalledTimes(2)
    expect(outcome.completed).toBe(1)
    expect(outcome.results).toHaveLength(1)
    expect(outcome.failures).toEqual([{ index: 3, sql: 'SELECT FAIL;', message: 'constraint failed' }])
    expect(outcome.committed).toBe(false)
  })

  it('stops before the next batch statement after cancellation and never claims an in-flight transaction was cancelled', async () => {
    let resolveQuery!: (result: QueryResult) => void
    const query = vi.fn(() => new Promise<QueryResult>((resolve) => { resolveQuery = resolve }))
    let cancel = false
    const pending = executeDataStatements(driver(query), [{ sql: 'SELECT 1' }, { sql: 'SELECT 2' }], {
      mode: 'batch',
      shouldCancel: () => cancel,
    })
    cancel = true
    resolveQuery(emptyResult)
    const outcome = await pending
    expect(outcome.cancelled).toBe(true)
    expect(outcome.completed).toBe(1)
    expect(query).toHaveBeenCalledTimes(1)

    let resolveTransaction!: () => void
    cancel = false
    const transaction = vi.fn(() => new Promise<void>((resolve) => { resolveTransaction = resolve }))
    const transactionPending = executeDataStatements(driver(query, transaction), [{ sql: 'SELECT 1' }], {
      mode: 'transaction',
      shouldCancel: () => cancel,
    })
    cancel = true
    resolveTransaction()
    await expect(transactionPending).resolves.toMatchObject({ cancelled: true, committed: true, completed: 1 })
  })
})

describe('export row scope', () => {
  it('selects page, selected, and visible rows without treating invalid selection indexes as data', () => {
    const rows = [[1], [2], [3]]
    expect(selectExportRows(rows, new Set([2, 0, 99, -1]), 'page', [[1], [2]])).toEqual([[1], [2]])
    expect(selectExportRows(rows, new Set([2, 0, 99, -1]), 'selected')).toEqual([[1], [3]])
    expect(selectExportRows(rows, new Set(), 'visible')).toBe(rows)
    expect(exportFilename('target', 'csv', true)).toBe('target.partial.csv')
    expect(exportFilename('target', 'json', false)).toBe('target.json')
  })

  it('preserves special JSON column names as data instead of changing the object prototype', () => {
    const parsed = JSON.parse(toJson(['__proto__', 'constructor'], [['safe', 1]])) as Array<Record<string, unknown>>
    expect(Object.prototype.hasOwnProperty.call(parsed[0], '__proto__')).toBe(true)
    expect(parsed[0]?.['__proto__']).toBe('safe')
    expect(parsed[0]?.constructor).toBe(1)
  })
})

describe('real SQLite restore transactions', () => {
  it('restores a wrapped SQL dump atomically without executing its transaction controls', async () => {
    const database = new DatabaseSync(':memory:')
    databases.push(database)
    const prepared = prepareSqlRestoreStatements(parseSqlRestore(`PRAGMA foreign_keys = OFF;
      BEGIN;
      CREATE TABLE restored (id INTEGER PRIMARY KEY, name TEXT);
      INSERT INTO restored VALUES (1, 'Ada');
      COMMIT;
      PRAGMA foreign_keys = ON;`))
    const outcome = await executeDataStatements(sqliteDriver(database), prepared.statements, {
      mode: 'transaction',
      foreignKeysOff: true,
      sourceIndexes: prepared.sourceIndexes,
    })
    expect(outcome.committed).toBe(true)
    expect(database.prepare('SELECT id, name FROM restored').all()).toEqual([{ id: 1, name: 'Ada' }])
  })

  it('rolls back every JSON insert when one mapped row violates a constraint', async () => {
    const database = new DatabaseSync(':memory:')
    databases.push(database)
    database.exec('CREATE TABLE target (id INTEGER PRIMARY KEY, name TEXT)')
    const target = table('CREATE TABLE target (id INTEGER PRIMARY KEY, name TEXT)')
    const parsed = parseJsonImport('[{"id":1,"name":"Ada"},{"id":1,"name":"Duplicate"}]', 'json')
    const statements = buildJsonImportStatements(target, parsed, ['id', 'name'])
    const outcome = await executeDataStatements(sqliteDriver(database), statements, { mode: 'transaction' })
    expect(outcome.committed).toBe(false)
    expect(outcome.failures).toHaveLength(1)
    expect(database.prepare('SELECT COUNT(*) AS count FROM target').get()).toEqual({ count: 0 })
  })

  it('keeps foreign-key enforcement enabled for JSON imports', async () => {
    const database = new DatabaseSync(':memory:')
    databases.push(database)
    database.exec('PRAGMA foreign_keys = ON')
    database.exec('CREATE TABLE parent (id INTEGER PRIMARY KEY)')
    database.exec('CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id))')
    const target = table('CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id))')
    const parsed = parseJsonImport('[{"id":1,"parent_id":99}]', 'json')
    const statements = buildJsonImportStatements(target, parsed, ['id', 'parent_id'])
    const outcome = await executeDataStatements(sqliteDriver(database), statements, { mode: 'transaction' })
    expect(outcome.committed).toBe(false)
    expect(outcome.failures).toHaveLength(1)
    expect(database.prepare('SELECT COUNT(*) AS count FROM child').get()).toEqual({ count: 0 })
  })
})

describe('strict JSON and NDJSON import', () => {
  it('parses flat object rows and reports NDJSON line failures', () => {
    const json = parseJsonImport('[{"id":1,"name":"Ada"},{"id":2,"name":"Bob"}]', 'json')
    expect(json.columns).toEqual(['id', 'name'])
    expect(json.rows).toEqual([[1, 'Ada'], [2, 'Bob']])
    const ndjson = parseJsonImport('{"id":1}\n\n{"id":2}\n', 'ndjson')
    expect(ndjson.rows).toEqual([[1], [2]])
    expect(() => parseJsonImport('{"id":1}\nnot-json\n', 'ndjson')).toThrow(/line 2/i)
  })

  it('rejects trailing JSON, non-object rows, inconsistent keys, and oversized inputs', () => {
    expect(() => parseJsonImport('[{"id":1}] trailing', 'json')).toThrow(/invalid json/i)
    expect(() => parseJsonImport('[1]', 'json')).toThrow(/object/i)
    expect(() => parseJsonImport('[{"id":1},{"name":"Bob"}]', 'json')).toThrow(/columns/i)
    expect(() => parseJsonImport('[{"id":1},{"id":2}]', 'json', { maxRows: 1 })).toThrow(/row budget/i)
    expect(() => parseJsonImport('[{"id":1}]', 'json', { maxBytes: 2 })).toThrow(/byte budget/i)
    expect(DEFAULT_IMPORT_BUDGET.maxRows).toBe(50_000)
  })

  it('maps values through target SQLite affinities and builds quoted, bounded INSERT statements', () => {
    const target = table('CREATE TABLE target (id INTEGER, score REAL, active INTEGER, payload TEXT, data BLOB)')
    const parsed = parseJsonImport(JSON.stringify([
      { id: 1, score: 1.5, active: true, payload: { ok: true }, data: "X'0102'" },
      { id: 2, score: 2, active: false, payload: null, data: [3, 4] },
    ]), 'json')
    const statements = buildJsonImportStatements(target, parsed, ['id', 'score', 'active', 'payload', 'data'])
    expect(statements).toHaveLength(1)
    expect(statements[0]?.sql).toContain('INSERT INTO "target"')
    expect(statements[0]?.sql).toContain("'{\"ok\":true}'")
    expect(statements[0]?.sql).toContain("X'0102'")
    expect(statements[0]?.sql).toContain("X'0304'")
    expect(statements[0]?.sql).toContain('VALUES (1, 1.5, 1')
    expect(() => buildJsonImportStatements(target, parseJsonImport('[{"id":1.5}]', 'json'), ['id'])).toThrow(/integer/i)
    expect(() => buildJsonImportStatements(target, parsed, ['id', 'id', 'active', 'payload', 'data'])).toThrow(/more than once/i)
    expect(() => buildJsonImportStatements(target, parsed, ['', '', '', '', ''])).toThrow(/at least one column/i)
  })
})
