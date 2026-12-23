// @vitest-environment node
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import initSqlJs, { type Database as SqlJsDatabase, type SqlJsStatic } from 'sql.js'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  assertRowsAffected,
  buildDelete,
  buildRowsAffectedAssertion,
  buildUpdate,
  duplicatePrimaryKeyRows,
  rowKeyOf,
} from '../src/client/features/development/database/row-ops'
import { parseCreateTable } from '../src/client/features/development/database/schema-parse'
import {
  availableRowidAlias,
  internalRowidAlias,
  safePrimaryKeyColumns,
} from '../src/client/features/development/database/schema-utils'
import { affectsRows, runSqliteQuery, runSqliteTransaction } from '../src/client/features/development/database/sqlite-query'
import { initI18nForReading } from '../src/client/lib/i18n'

const require = createRequire(import.meta.url)
let SQL: SqlJsStatic
const openDatabases: SqlJsDatabase[] = []

beforeAll(async () => {
  await initI18nForReading('en-US')
  const wasmBinary = new Uint8Array(readFileSync(require.resolve('sql.js/dist/sql-wasm.wasm'))).buffer
  SQL = await initSqlJs({ wasmBinary })
})

afterEach(() => {
  for (const db of openDatabases.splice(0)) db.close()
})

function sqlite(sql = ''): SqlJsDatabase {
  const db = new SQL.Database()
  db.exec(sql)
  openDatabases.push(db)
  return db
}

function scalar(db: SqlJsDatabase, sql: string): unknown {
  return runSqliteQuery(db, sql).rows[0]?.[0]
}

function runNodeStatement(db: DatabaseSync, statement: { sql: string; params?: unknown[] }) {
  return db.prepare(statement.sql).run(...(statement.params ?? []) as SQLInputValue[])
}

describe('database row identity', () => {
  it('rejects nullable primary keys and accepts non-null or WITHOUT ROWID keys', () => {
    const nullable = parseCreateTable('CREATE TABLE t (a TEXT, b TEXT, PRIMARY KEY (a, b))')!
    expect(safePrimaryKeyColumns(nullable)).toEqual([])

    const nonNull = parseCreateTable('CREATE TABLE t (a TEXT NOT NULL, b TEXT NOT NULL, PRIMARY KEY (a, b))')!
    expect(safePrimaryKeyColumns(nonNull)).toEqual(['a', 'b'])

    const withoutRowid = parseCreateTable('CREATE TABLE t (a TEXT PRIMARY KEY) WITHOUT ROWID')!
    expect(safePrimaryKeyColumns(withoutRowid)).toEqual(['a'])

    expect(safePrimaryKeyColumns(parseCreateTable('CREATE TABLE t (id INTEGER PRIMARY KEY)')!)).toEqual(['id'])
    expect(safePrimaryKeyColumns(parseCreateTable('CREATE TABLE t (id INTEGER PRIMARY KEY DESC)')!)).toEqual([])
  })

  it('selects the first unshadowed rowid alias and becomes read-only when all are shadowed', () => {
    expect(availableRowidAlias(parseCreateTable('CREATE TABLE t (id INTEGER)')!)).toBe('rowid')
    expect(availableRowidAlias(parseCreateTable('CREATE TABLE t (ROWID TEXT, id INTEGER)')!)).toBe('_rowid_')
    expect(availableRowidAlias(parseCreateTable('CREATE TABLE t (rowid TEXT, _ROWID_ TEXT, id INTEGER)')!)).toBe('oid')
    const shadowed = parseCreateTable('CREATE TABLE t (rowid TEXT, _rowid_ TEXT, oid TEXT)')!
    expect(availableRowidAlias(shadowed)).toBeNull()
    expect(availableRowidAlias(parseCreateTable('CREATE TABLE t (id INTEGER PRIMARY KEY) WITHOUT ROWID')!)).toBeNull()
    expect(availableRowidAlias({ name: 'unknown', sql: '', columns: [], tableConstraints: [], withoutRowid: false, strict: false })).toBeNull()
    expect(rowKeyOf(['same'], ['rowid', '_rowid_', 'oid'], [], 1, { rowidAlias: null })).toEqual({ kind: 'none' })
    expect(buildDelete('t', rowKeyOf(['same'], ['rowid', '_rowid_', 'oid'], [], 1, { rowidAlias: null }))).toBeNull()
  })

  it('avoids case-insensitive collisions with the internal rowid result alias', () => {
    const table = parseCreateTable('CREATE TABLE t (__INKSTONE_ROWID__ TEXT, id INTEGER)')!
    const alias = internalRowidAlias(table)
    expect(alias.toLowerCase()).not.toBe('__inkstone_rowid__')
    expect(table.columns.some((column) => column.name.toLowerCase() === alias.toLowerCase())).toBe(false)
  })

  it('falls back from a null key value to the selected hidden rowid alias', () => {
    const key = rowKeyOf([null, 'x'], ['a', 'b'], ['a', 'b'], 7, { rowidAlias: 'oid' })
    expect(key).toEqual({ kind: 'rowid', rowid: 7, alias: 'oid' })
    expect(buildUpdate('t', key, [['b', 'y']])).toMatchObject({
      sql: 'UPDATE "t" SET "b" = ? WHERE oid = ?',
      params: ['y', 7],
      expectedRowsAffected: 1,
    })
    expect(rowKeyOf([null], ['a'], ['a'], 7, { rowidAlias: null })).toEqual({ kind: 'none' })
  })

  it('marks every row in a duplicate primary-key group unsafe', () => {
    expect(duplicatePrimaryKeyRows([[1, 'x'], [1, 'x'], [2, 'y']], ['a', 'b'], ['a', 'b'])).toEqual(new Set([0, 1]))
  })

  it('hashes composite primary keys including BLOBs, NULL and non-finite numbers', () => {
    const rows = [
      [new Uint8Array([1, 2]), Number.NaN],
      [new Uint8Array([1, 2]), Number.NaN],
      [new Uint8Array([1, 3]), Number.NaN],
      [null, 'x'],
      [undefined, 'x'],
      [-0, 'x'],
      [0, 'x'],
    ]
    expect(duplicatePrimaryKeyRows(rows, ['a', 'b'], ['a', 'b'])).toEqual(new Set([0, 1]))
    expect(duplicatePrimaryKeyRows([[1], [1], [1]], ['a'], ['a'])).toEqual(new Set([0, 1, 2]))
  })

  it('updates one nullable-primary-key row through its hidden rowid', () => {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec("CREATE TABLE t (a TEXT, b TEXT, PRIMARY KEY (a, b)); INSERT INTO t VALUES (NULL, 'x'), (NULL, 'x');")
      const parsed = parseCreateTable('CREATE TABLE t (a TEXT, b TEXT, PRIMARY KEY (a, b))')!
      const alias = availableRowidAlias(parsed)!
      const result = db.prepare(`SELECT ${alias} AS identity, * FROM t ORDER BY ${alias}`).all()
      const first = result[0]!
      const key = rowKeyOf(
        [first.a, first.b],
        ['a', 'b'],
        safePrimaryKeyColumns(parsed),
        first.identity,
        { rowidAlias: alias },
      )
      const update = buildUpdate('t', key, [['b', 'changed']])!
      const changed = runNodeStatement(db, update)
      expect(changed.changes).toBe(1)
      expect(db.prepare('SELECT b FROM t ORDER BY rowid').all().map((row) => row.b)).toEqual(['changed', 'x'])
    } finally {
      db.close()
    }
  })

  it('requires exactly one affected row for update and delete guards', () => {
    expect(() => assertRowsAffected(1, 1)).not.toThrow()
    expect(() => assertRowsAffected(0, 1)).toThrow('Expected 1 affected row')
    expect(() => assertRowsAffected(2, 1)).toThrow('received 2')
    expect(() => assertRowsAffected(undefined, 1)).toThrow('unknown')
    expect(buildDelete('t', { kind: 'rowid', rowid: 3, alias: '_rowid_' })).toMatchObject({
      sql: 'DELETE FROM "t" WHERE _rowid_ = ?',
      expectedRowsAffected: 1,
    })
  })
})

describe('local SQLite statement and transaction boundaries', () => {
  it('rejects multiple query statements before executing either one', () => {
    const db = sqlite('CREATE TABLE t (v INTEGER)')
    expect(() => runSqliteQuery(db, 'INSERT INTO t VALUES (1); INSERT INTO t VALUES (2)')).toThrow('exactly one')
    expect(scalar(db, 'SELECT COUNT(*) FROM t')).toBe(0)
  })

  it('accepts one statement with comments, strings and trigger-body semicolons', () => {
    const db = sqlite('CREATE TABLE t (v TEXT)')
    const inserted = runSqliteQuery(db, "/* lead */ INSERT INTO t VALUES ('a;b'); -- trail\n")
    expect(inserted.rowsAffected).toBe(1)
    expect(scalar(db, 'SELECT COUNT(*) FROM t')).toBe(1)

    db.exec(`CREATE TABLE log (v TEXT);
      CREATE TRIGGER tr AFTER INSERT ON t BEGIN
        INSERT INTO log VALUES ('one;two');
        INSERT INTO log VALUES (NEW.v);
      END;`)
    expect(() => runSqliteQuery(db, "INSERT INTO t VALUES ('three;four')")).not.toThrow()
    expect(scalar(db, 'SELECT COUNT(*) FROM log')).toBe(2)
  })

  it('classifies the main CTE verb without mistaking SELECT functions for writes', () => {
    const read = "WITH x AS (SELECT 1) SELECT replace('a', 'a', 'b') FROM x"
    expect(affectsRows(read)).toBe(false)
    expect(affectsRows('WITH x AS (SELECT 1) INSERT INTO t VALUES (1)')).toBe(true)
    expect(affectsRows('WITH x AS (SELECT 1) UPDATE t SET v = 2')).toBe(true)
    expect(affectsRows('WITH x AS (SELECT 1) DELETE FROM t')).toBe(true)
    expect(affectsRows('WITH x AS (SELECT 1) REPLACE INTO t VALUES (1)')).toBe(true)
    expect(affectsRows('WITH x AS (SELECT "(") INSERT INTO t VALUES (1)')).toBe(true)

    const db = sqlite('CREATE TABLE t (v INTEGER); INSERT INTO t VALUES (1)')
    expect(runSqliteQuery(db, read).rowsAffected).toBe(0)
  })

  it.each([
    'BEGIN',
    'BEGIN TRANSACTION',
    'COMMIT',
    'END',
    'ROLLBACK',
    'SAVEPOINT sp',
    'RELEASE sp',
    'ROLLBACK TO sp',
    '/* comment */ CoMmIt',
    '-- comment\nROLLBACK',
    'PRAGMA journal_mode = WAL',
    'PRAGMA main.journal_mode(WAL)',
    'PRAGMA defer_foreign_keys = ON',
    'PRAGMA foreign_keys = OFF',
    'PRAGMA locking_mode = EXCLUSIVE',
    'PRAGMA synchronous = OFF',
    'PRAGMA read_uncommitted = ON',
  ])('rejects transaction control before any statement runs: %s', async (control) => {
    const db = sqlite('CREATE TABLE t (v INTEGER)')
    await expect(runSqliteTransaction(db, [
      { sql: 'INSERT INTO t VALUES (1)' },
      { sql: control },
      { sql: 'INSERT INTO t VALUES (2)' },
    ])).rejects.toThrow(/not allowed|cannot change/)
    expect(scalar(db, 'SELECT COUNT(*) FROM t')).toBe(0)
  })

  it('allows read-only transaction pragmas', async () => {
    const db = sqlite()
    await expect(runSqliteTransaction(db, [
      { sql: 'PRAGMA foreign_keys' },
      { sql: 'PRAGMA journal_mode' },
    ])).resolves.toBeUndefined()
  })

  it('restores foreign_keys after success and after rollback', async () => {
    const db = sqlite(`PRAGMA foreign_keys = ON;
      CREATE TABLE parent (id INTEGER PRIMARY KEY);
      CREATE TABLE child (parent_id INTEGER REFERENCES parent(id));
      INSERT INTO parent VALUES (1);`)

    await runSqliteTransaction(db, [{ sql: 'INSERT INTO child VALUES (99)' }], { foreignKeysOff: true })
    expect(scalar(db, 'PRAGMA foreign_keys')).toBe(1)
    expect(scalar(db, 'SELECT COUNT(*) FROM child')).toBe(1)

    await expect(runSqliteTransaction(db, [
      { sql: 'INSERT INTO child VALUES (98)' },
      { sql: 'INSERT INTO missing VALUES (1)' },
    ], { foreignKeysOff: true })).rejects.toThrow('missing')
    expect(scalar(db, 'PRAGMA foreign_keys')).toBe(1)
    expect(scalar(db, 'SELECT COUNT(*) FROM child')).toBe(1)
  })

  it('preserves an originally disabled foreign_keys setting', async () => {
    const db = sqlite(`PRAGMA foreign_keys = OFF;
      CREATE TABLE parent (id INTEGER PRIMARY KEY);
      CREATE TABLE child (parent_id INTEGER REFERENCES parent(id));`)
    await runSqliteTransaction(db, [{ sql: 'INSERT INTO child VALUES (99)' }], { foreignKeysOff: true })
    expect(scalar(db, 'PRAGMA foreign_keys')).toBe(0)
    expect(scalar(db, 'SELECT COUNT(*) FROM child')).toBe(1)

    await expect(runSqliteTransaction(db, [
      { sql: 'INSERT INTO child VALUES (98)' },
      { sql: 'INSERT INTO missing VALUES (1)' },
    ], { foreignKeysOff: true })).rejects.toThrow('missing')
    expect(scalar(db, 'PRAGMA foreign_keys')).toBe(0)
    expect(scalar(db, 'SELECT COUNT(*) FROM child')).toBe(1)
  })

  it.each(['UPDATE', 'DELETE'])('rolls back a guarded %s when rowsAffected is not one', async (verb) => {
    const db = sqlite("CREATE TABLE t (id INTEGER, v TEXT); INSERT INTO t VALUES (1, 'a'), (1, 'b'), (3, 'c');")
    const statement = verb === 'UPDATE'
      ? { sql: "UPDATE t SET v = 'changed' WHERE id = ?", params: [1], expectedRowsAffected: 1 }
      : { sql: 'DELETE FROM t WHERE id = ?', params: [1], expectedRowsAffected: 1 }
    await expect(runSqliteTransaction(db, [
      { sql: "UPDATE t SET v = 'changed' WHERE id = ?", params: [3] },
      statement,
    ])).rejects.toThrow('Expected 1 affected row')
    expect(scalar(db, 'SELECT COUNT(*) FROM t')).toBe(3)
    expect(scalar(db, "SELECT COUNT(*) FROM t WHERE v = 'changed'")).toBe(0)
  })

  it('keeps the remote row-count assertion inert for a single affected row', async () => {
    const db = sqlite("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT); INSERT INTO t VALUES (1, 'a');")
    await runSqliteTransaction(db, [
      { sql: "UPDATE t SET v = 'changed' WHERE id = 1" },
      { sql: buildRowsAffectedAssertion().sql },
    ])
    expect(scalar(db, "SELECT v FROM t WHERE id = 1")).toBe('changed')
  })

  it('keeps ordinary multi-row transaction statements available', async () => {
    const db = sqlite("CREATE TABLE t (id INTEGER); INSERT INTO t VALUES (1), (2);")
    await runSqliteTransaction(db, [{ sql: 'UPDATE t SET id = id + 10' }])
    expect(scalar(db, 'SELECT COUNT(*) FROM t WHERE id >= 10')).toBe(2)
  })

  it.each(['UPDATE', 'DELETE'])('makes a remote %s count mismatch fail inside its transaction', (verb) => {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec("CREATE TABLE t (id INTEGER, v TEXT); INSERT INTO t VALUES (1, 'a'), (1, 'b');")
      const statement = verb === 'UPDATE'
        ? buildUpdate('t', { kind: 'pk', values: { id: 1 } }, [['v', 'changed']])!
        : buildDelete('t', { kind: 'pk', values: { id: 1 } })!
      db.exec('BEGIN')
      try {
        runNodeStatement(db, statement)
        db.prepare(buildRowsAffectedAssertion().sql).run()
        db.exec('COMMIT')
        throw new Error('Expected the row-count assertion to fail')
      } catch (error) {
        db.exec('ROLLBACK')
        expect(error).toBeInstanceOf(Error)
        expect((error as Error).message).toContain('integer overflow')
      }
      expect(db.prepare('SELECT COUNT(*) AS count FROM t').get()?.count).toBe(2)
    } finally {
      db.close()
    }
  })

  it('allows a remote mutation when exactly one row is affected', () => {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT); INSERT INTO t VALUES (1, 'a');")
      const statements = [
        buildUpdate('t', { kind: 'pk', values: { id: 1 } }, [['v', 'changed']])!,
        buildRowsAffectedAssertion(),
      ]
      db.exec('BEGIN')
      for (const statement of statements) runNodeStatement(db, statement)
      db.exec('COMMIT')
      expect(db.prepare('SELECT v FROM t WHERE id = 1').get()?.v).toBe('changed')
    } finally {
      db.close()
    }
  })

  it('rolls back earlier remote mutations when a later row-count assertion fails', () => {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT); INSERT INTO t VALUES (1, 'a');")
      const statements = [
        buildUpdate('t', { kind: 'pk', values: { id: 1 } }, [['v', 'changed']])!,
        buildRowsAffectedAssertion(),
        buildDelete('t', { kind: 'pk', values: { id: 99 } })!,
        buildRowsAffectedAssertion(),
      ]
      db.exec('BEGIN')
      try {
        for (const statement of statements) runNodeStatement(db, statement)
        db.exec('COMMIT')
        throw new Error('Expected the row-count assertion to fail')
      } catch (error) {
        db.exec('ROLLBACK')
        expect((error as Error).message).toContain('integer overflow')
      }
      expect(db.prepare('SELECT v FROM t WHERE id = 1').get()?.v).toBe('a')
    } finally {
      db.close()
    }
  })
})
