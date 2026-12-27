// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { parseCreateTable, parseCreateIndex, parseSchemaDefinition } from '../src/client/features/development/database/schema-parse'
import { buildTableDataSql, loadSchema, stableOrderBy } from '../src/client/features/development/database/schema-utils'
import { buildDistinctSql } from '../src/client/features/development/database/distinct-ops'
import { buildDataSearchSql, searchableColumns } from '../src/client/features/development/database/data-search'
import { buildInsertManySql, buildRowInsert, chunkInsertRows, insertRowsInChunks } from '../src/client/features/development/database/transfer-ops'
import { generateRows, generateValue, type GenConfig } from '../src/client/features/development/database/data-generate'
import { diagnoseSql } from '../src/client/features/development/database/sql-diagnostics'
import { computeColumnWidths } from '../src/client/features/development/database/snapshot'
import { diffSchemas, objectDiffStatements, schemaStatements } from '../src/client/features/development/database/schema-diff'
import { diffRows } from '../src/client/features/development/database/data-diff'
import { inferColumnType, parseCsv } from '../src/client/features/development/database/csv-parse'
import { projectColumns, sqlLiteral, toCsv, toInsertSql, toJson, toMarkdown, toSchemaSql, toUpdateSql } from '../src/client/features/development/database/export-utils'
import { transformValue } from '../src/client/features/development/database/transform-value'
import { INKSTONE_BLOB_KEY } from '../src/shared/development/database/types'
import { blobBytes, blobFileName, hexDump, imageSource } from '../src/client/features/development/database/blob-view'
import { buildWhere } from '../src/client/features/development/database/filter-ops'
import { listObjectsSql, previewSql, searchObjectsSql, tableInfoSql } from '../src/worker/development/database/tool-core'
import { SCHEMA_PROMPT_BUDGET_CHARS, buildSchemaPrompt } from '../src/client/features/development/database/schema-prompt'
import { asRowMutationConflict, assertRowsAffected, buildDelete, buildInsert, buildUpdate, fromTemporalInput, rowKeyOf, summarizeChildReferences, temporalKind, toTemporalInput } from '../src/client/features/development/database/row-ops'
import type { StudioDriver } from '../src/client/features/development/database/drivers'
import { bindPlaceholders, bindSqlStatements, findPlaceholders } from '../src/client/features/development/database/placeholders'
import { isConnectionLocked } from '../src/client/features/development/database/connection-policy'
import { isDestructiveSql, isSchemaChangeSql, isWriteSql, maskSqlForHistory, splitSqlStatements } from '../src/shared/development/database/sql-utils'

describe('development database core', () => {
  it('parses composite keys, constraints and index columns', () => {
    const table = parseCreateTable(`CREATE TABLE "t" (
      "a" INTEGER NOT NULL,
      "b" TEXT COLLATE NOCASE DEFAULT ('x,y'),
      "c" REAL,
      PRIMARY KEY ("a", "b"),
      UNIQUE ("b")
    ) WITHOUT ROWID STRICT`)
    expect(table?.columns.map((column) => column.name)).toEqual(['a', 'b', 'c'])
    expect(table?.columns[0]?.notNull).toBe(true)
    expect(table?.columns[0]?.pk).toBe(true)
    expect(table?.columns[1]?.pk).toBe(true)
    expect(table?.columns[1]?.default).toBe(`('x,y')`)
    expect(table?.withoutRowid).toBe(true)
    expect(table?.strict).toBe(true)

    const index = parseCreateIndex('CREATE INDEX "i" ON "t" ("a" COLLATE NOCASE DESC)')
    expect(index?.columns).toEqual(['a'])
  })

  it('parses index identity, expressions, ordering, collation and partial predicates without losing raw SQL', () => {
    const sql = 'CREATE UNIQUE INDEX "idx_metrics" ON "metrics" (lower("label") COLLATE NOCASE DESC, "amount" ASC) WHERE "amount" > 0;'
    const index = parseCreateIndex(sql)
    expect(index).toMatchObject({
      declarationName: 'idx_metrics',
      declarationTable: 'metrics',
      unique: true,
      columns: ['amount'],
      where: '"amount" > 0',
      preserveRaw: true,
    })
    expect(parseCreateIndex(`${sql} DROP TABLE metrics;`)).toBeNull()
    expect(parseCreateIndex('CREATE INDEX idx ON metrics (lower(label)) WHERE')).toBeNull()
  })

  it('parses one view or trigger definition and rejects mixed or multi-statement SQL', () => {
    expect(parseSchemaDefinition('CREATE VIEW active_users AS SELECT id FROM users WHERE id > 0;')).toEqual({
      kind: 'view', name: 'active_users',
    })
    expect(parseSchemaDefinition(`CREATE TRIGGER user_guard BEFORE INSERT ON users
      WHEN NEW.id < 0 BEGIN SELECT RAISE(ABORT, 'invalid'); END;`)).toEqual({
      kind: 'trigger', name: 'user_guard', table: 'users',
    })
    expect(parseSchemaDefinition('CREATE VIEW bad AS SELECT 1; DROP TABLE users;')).toBeNull()
    expect(parseSchemaDefinition('CREATE TABLE bad (id INTEGER)')).toBeNull()
    expect(parseSchemaDefinition('CREATE VIEW bad AS')).toBeNull()
  })

  it('splits trigger bodies without losing inner semicolons', () => {
    const statements = splitSqlStatements(`CREATE TRIGGER tr AFTER INSERT ON t BEGIN
      INSERT INTO log VALUES (1);
      INSERT INTO log VALUES (2);
    END;
    SELECT 1;`)
    expect(statements).toHaveLength(2)
    expect(statements[0]).toContain('INSERT INTO log VALUES (2);')
  })

  it('keeps temp triggers and CASE ... END bodies whole', () => {
    const temp = splitSqlStatements(`CREATE TEMP TRIGGER tr AFTER INSERT ON t BEGIN
      INSERT INTO log VALUES (1);
      INSERT INTO log VALUES (2);
    END;
    SELECT 1;`)
    expect(temp).toHaveLength(2)
    expect(temp[0]).toContain('INSERT INTO log VALUES (2);')
    const withCase = splitSqlStatements(`CREATE TRIGGER tr AFTER INSERT ON t BEGIN
      UPDATE t SET v = CASE WHEN NEW.x IS NULL THEN 'a' ELSE 'b' END;
      INSERT INTO log(msg) VALUES ('done');
    END;`)
    expect(withCase).toHaveLength(1)
    expect(withCase[0]).toContain("INSERT INTO log(msg) VALUES ('done');")
  })

  it('treats WITH-prefixed DML and ATTACH as writes, and read PRAGMAs as reads', () => {
    expect(isWriteSql('WITH doomed AS (SELECT id FROM t) DELETE FROM t WHERE id IN (SELECT id FROM doomed)')).toBe(true)
    expect(isWriteSql("WITH x AS (SELECT 1) UPDATE t SET v = 'x'")).toBe(true)
    expect(isWriteSql("ATTACH DATABASE 'extra.db' AS extra")).toBe(true)
    expect(isWriteSql('PRAGMA table_info(t)')).toBe(false)
    expect(isWriteSql('PRAGMA journal_mode = WAL')).toBe(true)
    expect(isDestructiveSql('WITH doomed AS (SELECT id FROM t) DELETE FROM t')).toBe(true)
    expect(isDestructiveSql('WITH doomed AS (SELECT id FROM t) DELETE FROM t WHERE id IN (SELECT id FROM doomed)')).toBe(false)
  })

  it('treats ANALYZE and PRAGMA setters as writes, including schema-qualified forms', () => {
    expect(isWriteSql('ANALYZE')).toBe(true)
    expect(isWriteSql('ANALYZE users')).toBe(true)
    for (const sql of [
      'PRAGMA page_size = 65536',
      'PRAGMA page_size(65536)',
      "PRAGMA encoding = 'UTF-16'",
      'PRAGMA main.page_size = 65536',
      'PRAGMA main.page_size(65536)',
      "PRAGMA main.encoding = 'UTF-16'",
      'PRAGMA page_size.unknown_setting',
    ]) {
      expect(isWriteSql(sql), sql).toBe(true)
    }
    for (const sql of [
      'PRAGMA page_size',
      'PRAGMA encoding',
      'PRAGMA main.page_size',
      'PRAGMA main.encoding',
      'PRAGMA main.table_info(users)',
      'PRAGMA page_size /* = 1 */',
    ]) {
      expect(isWriteSql(sql), sql).toBe(false)
    }
  })

  it('binds named placeholders without changing text values', () => {
    const sql = `SELECT ':no', "a:no" FROM t WHERE id = :id -- :comment\n AND n = :n`
    expect(findPlaceholders(sql)).toEqual(['id', 'n'])
    expect(bindPlaceholders('SELECT * FROM t LIMIT :n', { n: '10' })).toEqual({
      sql: 'SELECT * FROM t LIMIT ?',
      params: ['10'],
    })
    expect(bindPlaceholders('SELECT :s, :s', { s: "a'b" })).toEqual({
      sql: 'SELECT ?, ?',
      params: ["a'b", "a'b"],
    })

    const db = new DatabaseSync(':memory:')
    try {
      const statement = db.prepare('SELECT ? AS value, typeof(?) AS storage')
      for (const value of ['NULL', '001', 'true', '']) {
        const row = statement.get(value, value) as { value: string; storage: string }
        expect(row.value).toBe(value)
        expect(row.storage).toBe('text')
      }
    } finally {
      db.close()
    }
  })

  it('binds every statement independently for editor and file execution', () => {
    expect(bindSqlStatements('SELECT :value; SELECT :value, :empty;', { value: 'NULL', empty: '' })).toEqual([
      { sql: 'SELECT ?;', params: ['NULL'] },
      { sql: 'SELECT ?, ?;', params: ['NULL', ''] },
    ])
    expect(() => bindPlaceholders('SELECT :missing', {})).toThrow('Missing value for placeholder :missing')
  })

  it('projects columns and row values together when a column is hidden', () => {
    const projected = projectColumns(
      ['id', 'name', 'email', 'age'],
      [[1, 'Alice', 'alice@example.com', 30]],
      new Set([2]),
    )
    expect(projected.columns).toEqual(['id', 'name', 'age'])
    expect(projected.rows).toEqual([[1, 'Alice', 30]])
    expect(toCsv(projected.columns, projected.rows, { bom: false })).toBe('id,name,age\r\n1,Alice,30')
  })

  it('omits untouched insert columns so defaults apply', () => {
    const insert = buildInsert('users', [['name', 'NewGuy']])
    expect(insert?.sql).toBe('INSERT INTO "users" ("name") VALUES (?)')
    expect(insert?.params).toEqual(['NewGuy'])
    expect(buildInsert('t', [])).toEqual({ sql: 'INSERT INTO "t" DEFAULT VALUES', params: [] })
    expect(buildInsert('t', [['created_at', null]])?.params).toEqual([null])
  })

  it('filters only exact internal object names for the active driver', async () => {
    const rows = [
      ['table', 'users', 'users', 'CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)'],
      ['table', 'sqlite_sequence', 'sqlite_sequence', 'CREATE TABLE sqlite_sequence(name,seq)'],
      ['table', 'sqlite_stat1', 'sqlite_stat1', 'CREATE TABLE sqlite_stat1(tbl,idx,stat)'],
      ['table', 'sqlite_custom', 'sqlite_custom', 'CREATE TABLE sqlite_custom(id INTEGER)'],
      ['table', '_cf_KV', '_cf_KV', 'CREATE TABLE _cf_KV(key TEXT PRIMARY KEY, value BLOB)'],
      ['table', '_cf_METADATA', '_cf_METADATA', 'CREATE TABLE _cf_METADATA(id INTEGER)'],
      ['table', '_cf_custom', '_cf_custom', 'CREATE TABLE _cf_custom(id INTEGER)'],
      ['index', 'idx_users_name', 'users', 'CREATE INDEX idx_users_name ON users(name)'],
      ['index', 'idx_sequence', 'sqlite_sequence', 'CREATE INDEX idx_sequence ON sqlite_sequence(seq)'],
      ['view', 'v_users', 'v_users', 'CREATE VIEW v_users AS SELECT name FROM users'],
      ['trigger', 'trg_users', 'users', 'CREATE TRIGGER trg_users AFTER INSERT ON users BEGIN SELECT 1; END'],
      ['trigger', 'trg_sequence', 'sqlite_sequence', 'CREATE TRIGGER trg_sequence AFTER INSERT ON sqlite_sequence BEGIN SELECT 1; END'],
    ]
    const driverFor = (type: StudioDriver['type']): StudioDriver => ({
      type,
      label: 'fake',
      close: () => {},
      transaction: async () => {},
      isDirty: () => false,
      markSaved: () => {},
      query: async () => ({ columns: ['type', 'name', 'tbl_name', 'sql'], rows, durationMs: 0 }),
    })

    const sqlite = await loadSchema(driverFor('sqlite'))
    expect(sqlite.tables.map((table) => table.name)).toEqual([
      'users', 'sqlite_custom', '_cf_KV', '_cf_METADATA', '_cf_custom',
    ])
    expect(sqlite.indexes.map((index) => index.name)).toEqual(['idx_users_name'])
    expect(sqlite.triggers.map((trigger) => trigger.name)).toEqual(['trg_users'])

    const d1 = await loadSchema(driverFor('d1'))
    expect(d1.tables.map((table) => table.name)).toEqual(['users', 'sqlite_custom', '_cf_custom'])
    expect(d1.views.map((view) => view.name)).toEqual(['v_users'])
    expect(d1.indexes.map((index) => index.name)).toEqual(['idx_users_name'])
    expect(d1.triggers.map((trigger) => trigger.name)).toEqual(['trg_users'])
  })

  it('keeps an unparseable table and reads its columns from pragmas instead of failing the schema', async () => {
    const driver: StudioDriver = {
      type: 'sqlite',
      label: 'fake',
      close: () => {},
      transaction: async () => {},
      isDirty: () => false,
      markSaved: () => {},
      query: async (sql) => sql.includes('pragma_table_xinfo')
        ? {
            columns: ['table_name', 'column_name', 'column_type', 'column_not_null', 'column_default', 'column_pk', 'column_hidden'],
            rows: [['broken', 'id', 'INTEGER', 0, null, 1, 0]],
            durationMs: 0,
          }
        : {
            columns: ['type', 'name', 'tbl_name', 'sql'],
            rows: [['table', 'broken', 'broken', 'CREATE TABLE broken']],
            durationMs: 0,
          },
    }
    const schema = await loadSchema(driver)
    expect(schema.unparsedTables).toEqual(['broken'])
    expect(schema.tables).toHaveLength(1)
    expect(schema.tables[0]).toMatchObject({ name: 'broken', unparsed: true })
    expect(schema.tables[0]!.columns).toEqual([
      expect.objectContaining({ name: 'id', type: 'INTEGER', pk: true, pkPosition: 1 }),
    ])
  })

  it('loads virtual tables and CTAS tables through pragmas', async () => {
    const driver: StudioDriver = {
      type: 'sqlite',
      label: 'fake',
      close: () => {},
      transaction: async () => {},
      isDirty: () => false,
      markSaved: () => {},
      query: async (sql) => sql.includes('pragma_table_xinfo')
        ? {
            columns: ['table_name', 'column_name', 'column_type', 'column_not_null', 'column_default', 'column_pk', 'column_hidden'],
            rows: [
              ['docs', 'title', 'TEXT', 0, null, 0, 0],
              ['docs', 'body', 'TEXT', 0, null, 0, 0],
              ['snapshot', 'id', 'INTEGER', 0, null, 1, 0],
            ],
            durationMs: 0,
          }
        : {
            columns: ['type', 'name', 'tbl_name', 'sql'],
            rows: [
              ['table', 'docs', 'docs', 'CREATE VIRTUAL TABLE docs USING fts5(title, body)'],
              ['table', 'snapshot', 'snapshot', 'CREATE TABLE snapshot AS SELECT 1 AS id'],
            ],
            durationMs: 0,
          },
    }
    const schema = await loadSchema(driver)
    expect(schema.unparsedTables).toEqual(['docs', 'snapshot'])
    expect(schema.tables.map((table) => [table.name, table.columns.length])).toEqual([['docs', 2], ['snapshot', 1]])
  })

  it('masks literals in the durable history copy without damaging identifiers or placeholders', () => {
    expect(maskSqlForHistory("UPDATE users SET password = 'top-secret' WHERE id = 42"))
      .toBe("UPDATE users SET password = '?' WHERE id = ?")
    expect(maskSqlForHistory("INSERT INTO t1 VALUES (?1, X'0AFF', 'it''s')"))
      .toBe("INSERT INTO t1 VALUES (?1, X'?', '?')")
    expect(maskSqlForHistory('SELECT * FROM schema1.t2 LIMIT 10'))
      .toBe('SELECT * FROM schema1.t2 LIMIT ?')
  })

  it('treats a read-only connection as writable only while its unlock is in the future', () => {
    const now = 1_000
    expect(isConnectionLocked({ readOnly: true, unlockedUntil: 0 }, now)).toBe(true)
    expect(isConnectionLocked({ readOnly: true, unlockedUntil: now + 1 }, now)).toBe(false)
    expect(isConnectionLocked({ readOnly: true, unlockedUntil: now }, now)).toBe(true)
    expect(isConnectionLocked({ readOnly: false, unlockedUntil: 0 }, now)).toBe(false)
  })

  it('keeps the AI schema prompt inside its budget and leads with mentioned tables', () => {
    const wide = Array.from({ length: 50 }, (_, index) => ({
      name: `t${index}`,
      columns: Array.from({ length: 40 }, (_, column) => ({
        name: `col_${index}_${column}`.padEnd(30, 'x'),
        type: 'TEXT',
      })),
    }))
    const mentioned = { name: 'zzz_users', columns: [{ name: 'id', type: 'INTEGER' }] }
    const built = buildSchemaPrompt([...wide, mentioned], 'select id from zzz_users')
    expect(built.text.length).toBeLessThanOrEqual(SCHEMA_PROMPT_BUDGET_CHARS)
    expect(built.omitted, 'a 68k-char schema cannot fit the budget').toBeGreaterThan(0)
    expect(built.text.split('\n')[0]).toContain('zzz_users')

    const small = buildSchemaPrompt([mentioned, { name: 'orders', columns: [{ name: 'id', type: 'INTEGER' }] }], '')
    expect(small.omitted).toBe(0)
    expect(small.text).toBe('- zzz_users(id INTEGER)\n- orders(id INTEGER)')
  })

  it('detects statements that change the schema', () => {
    expect(isSchemaChangeSql('CREATE TABLE t (id INTEGER PRIMARY KEY)')).toBe(true)
    expect(isSchemaChangeSql('drop table if exists t')).toBe(true)
    expect(isSchemaChangeSql('ALTER TABLE t ADD COLUMN x TEXT')).toBe(true)
    expect(isSchemaChangeSql('SELECT "CREATE TABLE" FROM sqlite_master')).toBe(false)
    expect(isSchemaChangeSql('INSERT INTO t VALUES (1)')).toBe(false)
  })

  it('flags only irreversible statements for the confirmation', () => {
    expect(isDestructiveSql('DROP TABLE users')).toBe(true)
    expect(isDestructiveSql('truncate table t')).toBe(true)
    expect(isDestructiveSql('DELETE FROM users')).toBe(true)
    expect(isDestructiveSql('DELETE FROM users WHERE id = 1')).toBe(false)
    expect(isDestructiveSql('UPDATE users SET name = "x"')).toBe(true)
    expect(isDestructiveSql('UPDATE users SET name = "x" WHERE id = 1')).toBe(false)
    expect(isDestructiveSql('-- drop the old rows\nSELECT 1')).toBe(false)
    expect(isDestructiveSql("SELECT * FROM sqlite_master WHERE name LIKE 'drop%'")).toBe(false)
    expect(isDestructiveSql("SELECT sql FROM sqlite_master WHERE sql LIKE '%DROP TABLE%'")).toBe(false)
    expect(isDestructiveSql("SELECT * FROM notes WHERE body LIKE '%truncate%'")).toBe(false)
    expect(isDestructiveSql('/* DELETE FROM t */ INSERT INTO t VALUES (1)')).toBe(false)
  })

  it('builds a distinct-value query only for known columns', () => {
    const sql = buildDistinctSql('orders', 'status', ['id', 'status'])
    expect(sql).toContain('SELECT "status" AS value, COUNT(*) AS occurrences FROM "orders"')
    expect(sql).toContain('GROUP BY 1 ORDER BY occurrences DESC, value ASC LIMIT 50')
    expect(buildDistinctSql('orders', 'missing', ['id', 'status'])).toBeNull()
    expect(buildDistinctSql('t', 'a"b', ['a"b'])).toContain('"a""b"')
  })

  it('transforms cell values without touching the source', () => {
    expect(transformValue('  Hi  ', { kind: 'trim' })).toEqual({ ok: true, text: 'Hi' })
    expect(transformValue('{"a":1}', { kind: 'json' })).toEqual({ ok: true, text: '{\n  "a": 1\n}' })
    expect(transformValue('0', { kind: 'unixToDate', unit: 's' })).toEqual({ ok: true, text: '1970-01-01 00:00:00.000 UTC' })
    expect(transformValue('2023-11-14T22:13:20Z', { kind: 'dateToUnix' })).toEqual({ ok: true, text: '1700000000' })
    expect(transformValue('ff', { kind: 'baseConvert', fromBase: 16, toBase: 10 })).toEqual({ ok: true, text: '255' })
    expect(transformValue('-ff', { kind: 'baseConvert', fromBase: 16, toBase: 2 })).toEqual({ ok: true, text: '-11111111' })
    expect(transformValue('zz', { kind: 'baseConvert', fromBase: 10, toBase: 16 })).toEqual({ ok: false, error: 'invalid_number' })
    expect(transformValue('not json', { kind: 'json' })).toEqual({ ok: false, error: 'invalid_json' })
    expect(transformValue('x', { kind: 'dateToUnix' })).toEqual({ ok: false, error: 'invalid_date' })
  })

  it('renders markdown tables with escaped pipes and flattened newlines', () => {
    expect(toMarkdown(['a', 'b'], [['x|y', 'line\nbreak']])).toBe('| a | b |\n| --- | --- |\n| x\\|y | line break |')
  })

  it('builds UPDATE statements from the primary key and refuses keyless rows', () => {
    expect(toUpdateSql('items', ['id', 'name'], [7, 'stone'], [{ column: 'id', value: 7 }]))
      .toBe('UPDATE "items" SET "name" = \'stone\' WHERE "id" = 7;')
    expect(toUpdateSql('items', ['id'], [7], [{ column: 'rowid', value: 7 }]))
      .toBe('UPDATE "items" SET "id" = 7 WHERE "rowid" = 7;')
    expect(toUpdateSql('items', ['id', 'name'], [7, 'stone'], [])).toBeNull()
  })

  it('summarises the child tables a delete touches', () => {
    expect(summarizeChildReferences([
      { direction: 'child', table: 'orders', columns: [], rows: [[1], [2]] },
      { direction: 'parent', table: 'users', columns: [], rows: [[9]] },
      { direction: 'child', table: 'items', columns: [], rows: [[3]] },
      { direction: 'child', table: 'orders', columns: [], rows: [[4]] },
      { direction: 'child', table: 'logs', columns: [], rows: [] },
    ])).toEqual([{ table: 'orders', count: 3 }, { table: 'items', count: 1 }])
  })

  it('reads blobs, dumps hex and recognises image sources', () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x41])
    const encoded = Buffer.from(bytes).toString('base64')
    expect(blobBytes({ [INKSTONE_BLOB_KEY]: encoded })).toEqual(bytes)
    expect(blobBytes(new Uint8Array([1, 2]))).toEqual(new Uint8Array([1, 2]))
    expect(blobBytes('plain')).toBeNull()
    const dump = hexDump(bytes)
    expect(dump.text.split('\n')[0]).toContain('00000000  89 50 4e 47')
    expect(dump.truncated).toBe(false)
    expect(hexDump(new Uint8Array(5000)).truncated).toBe(true)
    expect(imageSource('data:image/png;base64,AAAA')).toBeTruthy()
    expect(imageSource('https://example.com/a.jpg?x=1')).toBeTruthy()
    expect(imageSource('https://example.com/a.txt')).toBeNull()
    expect(blobFileName('avatar', bytes)).toBe('avatar.png')
  })

  it('maps temporal column types to inputs and back', () => {
    expect(temporalKind('DATE')).toBe('date')
    expect(temporalKind('DATETIME')).toBe('datetime')
    expect(temporalKind('TIMESTAMP')).toBe('datetime')
    expect(temporalKind('TIME')).toBe('time')
    expect(temporalKind('TEXT')).toBeNull()
    expect(toTemporalInput('2024-05-01 08:30:00', 'datetime')).toBe('2024-05-01T08:30')
    expect(toTemporalInput('2024-05-01', 'date')).toBe('2024-05-01')
    expect(toTemporalInput('08:30:00', 'time')).toBe('08:30')
    expect(fromTemporalInput('2025-01-02T10:15', 'datetime')).toBe('2025-01-02 10:15:00')
    expect(fromTemporalInput('10:15', 'time')).toBe('10:15:00')
    expect(fromTemporalInput('2025-01-02', 'date')).toBe('2025-01-02')
  })

  it('builds data search SQL over text columns only', () => {
    const columns = searchableColumns([
      { name: 'id', type: 'INTEGER' },
      { name: 'avatar', type: 'BLOB' },
      { name: 'email', type: 'TEXT' },
    ])
    expect(columns).toEqual(['id', 'email'])
    const built = buildDataSearchSql('users', columns, 'bob', 500)
    expect(built?.sql).toContain('FROM "users" WHERE instr(lower(coalesce(cast("id" as text)')
    expect(built?.sql).toContain('LIMIT 100')
    expect(built?.params).toEqual(['bob', 'bob'])
    expect(buildDataSearchSql('users', [], 'bob', 10)).toBeNull()
    expect(buildDataSearchSql('users', columns, '   ', 10)).toBeNull()
  })

  it('parses CSV with quotes, escaped quotes and semicolon detection', () => {
    const parsed = parseCsv('name;note\r\n"a;b";"say ""hi"""\r\nplain;"line\nnext"\r\n')
    expect(parsed.delimiter).toBe(';')
    expect(parsed.headers).toEqual(['name', 'note'])
    expect(parsed.rows).toEqual([['a;b', 'say "hi"'], ['plain', 'line\nnext']])
    expect(parseCsv('1,2\n3,4', { hasHeader: false }).headers).toEqual(['column_1', 'column_2'])
    expect(inferColumnType(['1', '2', '3'])).toBe('INTEGER')
    expect(inferColumnType(['1', '2.5'])).toBe('REAL')
    expect(inferColumnType(['1', 'x'])).toBe('TEXT')
    expect(inferColumnType([])).toBe('TEXT')
  })

  it('quotes INSERT literals for transfer rows', () => {
    expect(buildRowInsert('t', ['a', 'b'], ["x'y", null])).toBe(`INSERT INTO "t" ("a", "b") VALUES ('x''y', NULL)`)
  })

  it('builds multi-row inserts, chunks them, and does not retry an uncertain failed chunk', async () => {
    expect(buildInsertManySql('t', ['a', 'b'], [[1, "x'y"], [null, 2]])).toBe(`INSERT INTO "t" ("a", "b") VALUES (1, 'x''y'), (NULL, 2)`)
    const chunks = chunkInsertRows(['a'], Array.from({ length: 120 }, (_, index) => [index]))
    expect(chunks.map((chunk) => chunk.length)).toEqual([50, 50, 20])
    const calls: string[] = []
    const driver: Pick<StudioDriver, 'query'> = {
      query: async (sql: string) => {
        calls.push(sql)
        if (sql.includes(', (')) throw new Error('batch rejected')
        if (sql.includes('999')) throw new Error('bad row')
        return { columns: [], rows: [], durationMs: 0 }
      },
    }
    const outcome = await insertRowsInChunks(driver, 't', ['a'], [[1], [999], [2]])
    expect(outcome.inserted).toBe(0)
    expect(outcome.failed).toBe(3)
    expect(outcome.errors).toEqual(['batch rejected'])
    expect(calls).toHaveLength(1)
    expect(calls[0]).toContain('), (')
  })

  it('generates deterministic rows for each generator kind', () => {
    const columns = [
      { name: 'id', config: { kind: 'sequence' as const, start: 100, step: 5 } },
      { name: 'score', config: { kind: 'integer' as const, min: 1, max: 10 } },
      { name: 'ratio', config: { kind: 'real' as const, min: 0, max: 1, decimals: 3 } },
      { name: 'name', config: { kind: 'text' as const, length: 5 } },
      { name: 'mail', config: { kind: 'email' as const } },
      { name: 'ip', config: { kind: 'ip' as const } },
      { name: 'day', config: { kind: 'date' as const } },
      { name: 'flag', config: { kind: 'bool' as const } },
      { name: 'kind', config: { kind: 'enum' as const, values: ['a', 'b'] } },
      { name: 'skip', config: { kind: 'skip' as const } },
    ]
    const first = generateRows(columns, 3, 7)
    const second = generateRows(columns, 3, 7)
    expect(first).toEqual(second)
    expect(first[0]?.[0]).toBe(100)
    expect(first[2]?.[0]).toBe(110)
    expect(Number(first[0]?.[1])).toBeGreaterThanOrEqual(1)
    expect(Number(first[0]?.[1])).toBeLessThanOrEqual(10)
    expect(String(first[0]?.[3])).toMatch(/^[a-z]{5}$/)
    expect(String(first[0]?.[4])).toMatch(/@example\.com$/)
    expect(String(first[0]?.[5])).toMatch(/^\d+\.\d+\.\d+\.\d+$/)
    expect(String(first[0]?.[6])).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(['a', 'b']).toContain(first[0]?.[8])
    expect(first[0]).toHaveLength(9)
    expect(generateRows([], 2)).toEqual([[], []])
  })

  it('rejects invalid generator ranges and non-finite generated values', () => {
    const invalid: Array<[GenConfig, RegExp]> = [
      [{ kind: 'integer', min: 2, max: 1 }, /min.*max/i],
      [{ kind: 'integer', min: 0.5, max: 1 }, /integer/i],
      [{ kind: 'integer', min: Number.NaN }, /finite/i],
      [{ kind: 'integer', max: Number.POSITIVE_INFINITY }, /finite/i],
      [{ kind: 'sequence', step: 0 }, /step/i],
      [{ kind: 'sequence', step: 1.5 }, /step/i],
      [{ kind: 'sequence', start: Number.POSITIVE_INFINITY }, /finite/i],
      [{ kind: 'real', min: 2, max: 1 }, /min.*max/i],
      [{ kind: 'real', min: -Number.MAX_VALUE, max: Number.MAX_VALUE }, /finite|range/i],
      [{ kind: 'real', decimals: -1 }, /decimals/i],
      [{ kind: 'real', decimals: 1.5 }, /decimals/i],
      [{ kind: 'real', decimals: 7 }, /decimals/i],
      [{ kind: 'text', length: 0 }, /length/i],
      [{ kind: 'text', length: 65 }, /length/i],
      [{ kind: 'enum', values: [] }, /enum/i],
      [{ kind: 'enum', values: ['   '] }, /enum/i],
    ]
    for (const [config, error] of invalid) {
      expect(() => generateRows([{ name: 'value', config }], 1), config.kind).toThrow(error)
    }
    expect(() => generateValue({ kind: 'integer', min: 0, max: 1 }, 0, () => Number.NaN)).toThrow(/finite/i)
    expect(() => generateRows([
      { name: 'value', config: { kind: 'sequence', start: Number.MAX_SAFE_INTEGER, step: 1 } },
    ], 2)).toThrow(/sequence.*(?:finite|safe)/i)
  })

  it('diffs schemas and emits only additive statements', () => {
    const source = [
      { name: 'users', sql: 'CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT)', columns: [
        { name: 'id', type: 'INTEGER', notNull: false, pk: true },
        { name: 'email', type: 'TEXT', notNull: false, pk: false },
        { name: 'age', type: 'INTEGER', notNull: false, pk: false },
      ] },
      { name: 'fresh', sql: 'CREATE TABLE fresh (id INTEGER)', columns: [{ name: 'id', type: 'INTEGER', notNull: false, pk: false }] },
    ]
    const target = [
      { name: 'users', sql: 'CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT, legacy TEXT)', columns: [
        { name: 'id', type: 'INTEGER', notNull: false, pk: true },
        { name: 'email', type: 'BLOB', notNull: true, pk: false },
        { name: 'legacy', type: 'TEXT', notNull: false, pk: false },
      ] },
      { name: 'stale', sql: 'CREATE TABLE stale (id INTEGER)', columns: [] },
    ]
    const diffs = diffSchemas(source, target)
    const users = diffs.find((diff) => diff.table === 'users')!
    expect(users.addedColumns.map((column) => column.name)).toEqual(['age'])
    expect(users.removedColumns).toEqual(['legacy'])
    expect(users.typeChanges).toEqual([{ column: 'email', from: 'BLOB', to: 'TEXT' }])
    expect(users.constraintChanges).toEqual([{ column: 'email', from: 'NOT NULL', to: 'NULL' }])
    expect(diffs.find((diff) => diff.table === 'fresh')?.missingInTarget).toBe(true)
    expect(diffs.find((diff) => diff.table === 'stale')?.missingInSource).toBe(true)
    const statements = schemaStatements(diffs, source)
    expect(statements).toContain('CREATE TABLE fresh (id INTEGER);')
    expect(statements).toContain('ALTER TABLE "users" ADD COLUMN "age" INTEGER;')
    expect(statements.some((statement) => statement.startsWith('DROP'))).toBe(false)
  })

  it('emits create/drop statements for missing and changed schema objects', () => {
    const statements = objectDiffStatements(
      {
        indexes: [{ name: 'i', sql: 'CREATE INDEX i ON t (a)' }],
        views: [{ name: 'v', sql: 'CREATE VIEW v AS SELECT 1' }],
        triggers: [{ name: 'tr', sql: 'CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; END' }],
      },
      {
        indexes: [{ name: 'i', sql: 'CREATE INDEX i ON t (a, b)' }],
        views: [],
        triggers: [],
      },
    )
    expect(statements).toEqual([
      'DROP INDEX IF EXISTS "i";',
      'CREATE INDEX i ON t (a);',
      'CREATE VIEW v AS SELECT 1;',
      'CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; END;',
    ])
  })

  it('shares quoted object queries between the agent and the assistant', () => {
    expect(listObjectsSql()).toContain("name NOT LIKE 'sqlite_%'")
    expect(searchObjectsSql()).toContain("ESCAPE '\\'")
    expect(previewSql('a"b', 999)).toBe('SELECT * FROM "a""b" LIMIT 200')
    expect(tableInfoSql('t')).toBe('PRAGMA table_info("t")')
  })

  it('orders paginated reads by primary key or rowid', () => {
    const composite = parseCreateTable('CREATE TABLE t (a INTEGER, b TEXT, PRIMARY KEY (a, b))')!
    expect(stableOrderBy(composite)).toBe('ORDER BY "a", "b"')
    const plain = parseCreateTable('CREATE TABLE t (a INTEGER)')!
    expect(stableOrderBy(plain)).toBe('ORDER BY rowid')
    const withoutRowid = parseCreateTable('CREATE TABLE t (a TEXT PRIMARY KEY) WITHOUT ROWID')!
    expect(stableOrderBy(withoutRowid)).toBe('ORDER BY "a"')
  })

  it('diffs rows into insert/update/delete statements', () => {
    const result = diffRows({
      table: 't',
      keyColumns: ['id'],
      sourceColumns: ['id', 'name', 'note'],
      sourceRows: [[1, 'a', 'x'], [2, 'b', null], [4, 'd', 'z']],
      targetColumns: ['id', 'name', 'note', 'extra'],
      targetRows: [[1, 'a', 'y'], [3, 'c', 'q']],
    })
    expect(result.inserts).toEqual([
      `INSERT INTO "t" ("id", "name", "note") VALUES (2, 'b', NULL);`,
      `INSERT INTO "t" ("id", "name", "note") VALUES (4, 'd', 'z');`,
    ])
    expect(result.updates).toEqual([`UPDATE "t" SET "note" = 'x' WHERE "id" = 1 COLLATE BINARY AND "name" = 'a' COLLATE BINARY AND "note" = 'y' COLLATE BINARY AND "extra" IS NULL;`])
    expect(result.deletes).toEqual([`DELETE FROM "t" WHERE "id" = 3 COLLATE BINARY AND "name" = 'c' COLLATE BINARY AND "note" = 'q' COLLATE BINARY AND "extra" IS NULL;`])
    expect(() => diffRows({ table: 't', keyColumns: ['missing'], sourceColumns: ['id'], sourceRows: [[1]], targetColumns: ['id'], targetRows: [] })).toThrow(/key column/i)
  })

  it('matches null keys with IS NULL and can omit deletes for a truncated sample', () => {
    const nullKey = diffRows({
      table: 't',
      keyColumns: ['k'],
      sourceColumns: ['k', 'v'],
      sourceRows: [[null, 'a']],
      targetColumns: ['k', 'v'],
      targetRows: [[null, 'b']],
    })
    expect(nullKey.updates).toEqual([`UPDATE "t" SET "v" = 'a' WHERE "k" IS NULL AND "v" = 'b' COLLATE BINARY;`])
    const deleted = diffRows({
      table: 't',
      keyColumns: ['k'],
      sourceColumns: ['k'],
      sourceRows: [],
      targetColumns: ['k'],
      targetRows: [[null]],
    })
    expect(deleted.deletes).toEqual([`DELETE FROM "t" WHERE "k" IS NULL;`])
    const kept = diffRows({
      table: 't',
      keyColumns: ['k'],
      sourceColumns: ['k'],
      sourceRows: [],
      targetColumns: ['k'],
      targetRows: [[7]],
    }, { allowDeletes: false })
    expect(kept.deletes).toEqual([])
  })

  it('diagnoses missing tables and unknown qualified columns', () => {
    const schema = {
      tables: [
        { name: 'users', columns: [{ name: 'id' }, { name: 'email' }] },
        { name: 'orders', columns: [{ name: 'id' }, { name: 'user_id' }] },
      ],
      views: [{ name: 'user_totals' }],
    }
    expect(diagnoseSql('SELECT * FROM missing_table', schema)).toEqual([{ kind: 'missing_table', name: 'missing_table' }])
    expect(diagnoseSql('SELECT u.nope FROM users u', schema)).toEqual([{ kind: 'unknown_column', table: 'users', column: 'nope' }])
    expect(diagnoseSql('SELECT u.email FROM users AS u', schema)).toEqual([])
    expect(diagnoseSql('WITH fresh AS (SELECT 1) SELECT * FROM fresh', schema)).toEqual([])
    expect(diagnoseSql('SELECT * FROM sqlite_master', schema)).toEqual([])
    expect(diagnoseSql("SELECT 'from ghosts' AS text FROM user_totals", schema)).toEqual([])
  })

  it('sizes snapshot columns between the bounds', () => {
    const widths = computeColumnWidths(['id', 'name'], [['1', 'Alice'], ['2', 'a'.repeat(200)]])
    expect(widths[0]).toBe(64)
    expect(widths[1]).toBe(320)
    expect(computeColumnWidths(['x'], [])[0]).toBe(64)
  })

  it('quotes CSV cells containing separators and newlines', () => {
    expect(toCsv(['a', 'b'], [['x,y', 'line\nbreak']], { bom: false })).toBe('a,b\r\n"x,y","line\nbreak"')
  })

  it('writes remote blob wrappers as hex literals', () => {
    const wrapper = { [INKSTONE_BLOB_KEY]: Buffer.from([1, 2, 3]).toString('base64') }
    expect(sqlLiteral(wrapper)).toBe("X'010203'")
    expect(toInsertSql('t', ['b'], [[wrapper]])).toBe('INSERT INTO "t" ("b") VALUES (X\'010203\');')
    expect(toCsv(['b'], [[wrapper]], { bom: false })).toBe("b\r\nX'010203'")
  })

  it('keeps __proto__ as an ordinary JSON export column', () => {
    const parsed = JSON.parse(toJson(['__proto__', 'constructor'], [['safe', 7]])) as Array<Record<string, unknown>>
    expect(Object.hasOwn(parsed[0]!, '__proto__')).toBe(true)
    expect(parsed[0]?.__proto__).toBe('safe')
    expect(parsed[0]?.constructor).toBe(7)
    expect(Object.getPrototypeOf(parsed[0]!)).toBe(Object.prototype)
  })

  it('neutralizes spreadsheet formulas in delimited exports without touching numbers', () => {
    expect(toCsv(['v'], [['=1+1']], { bom: false })).toBe("v\r\n'=1+1")
    expect(toCsv(['v'], [['@SUM(A1)']], { bom: false })).toBe("v\r\n'@SUM(A1)")
    expect(toCsv(['v'], [[-5]], { bom: false })).toBe('v\r\n-5')
  })

  it('dumps schema objects in dependency order with single terminators', () => {
    const sql = toSchemaSql({
      tables: [{ sql: 'CREATE TABLE a (id INTEGER);' }],
      indexes: [{ sql: 'CREATE INDEX i ON a (id)' }, { sql: null }],
      views: [{ sql: 'CREATE VIEW v AS SELECT * FROM a' }],
      triggers: [{ sql: 'CREATE TRIGGER t AFTER INSERT ON a BEGIN SELECT 1; END' }],
    })
    expect(sql).toBe([
      'CREATE TABLE a (id INTEGER);',
      'CREATE INDEX i ON a (id);',
      'CREATE VIEW v AS SELECT * FROM a;',
      'CREATE TRIGGER t AFTER INSERT ON a BEGIN SELECT 1; END;',
    ].join('\n\n') + '\n')
    expect(toSchemaSql({ tables: [], indexes: [], views: [], triggers: [] })).toBe('')
  })

  it('builds multi-column ORDER BY and drops unknown columns', () => {
    const { sql } = buildTableDataSql('t', {
      limit: 10,
      offset: 0,
      sort: [
        { column: 'a', dir: 'ASC' },
        { column: 'b', dir: 'DESC' },
        { column: 'missing', dir: 'ASC' },
      ],
    }, ['a', 'b'])
    expect(sql).toContain('ORDER BY "a" ASC, "b" DESC')
    expect(sql).not.toContain('missing')
    expect(sql).not.toContain('ORDER BY "a" DESC')
  })

  it('uses one search parameter per searched column and parameterises filter values', () => {
    const where = buildWhere([{ id: '1', column: 'name', op: 'contains', value: 'ali' }], 'bob', ['name', 'email'])
    expect(where?.params).toHaveLength(3)
    expect(where?.sql).toContain('instr(lower(coalesce(cast("name" as text)')
    expect(where?.sql).toContain('LIKE ? ESCAPE')

    const db = new DatabaseSync(':memory:')
    db.exec(`CREATE TABLE t (id INTEGER, name TEXT, email TEXT);
      INSERT INTO t VALUES (1, 'Alice', 'alice@example.com'), (2, 'Bob', 'bob@example.com'), (3, 'Bobby', 'b@example.com');`)
    const search = buildWhere([], 'bob', ['name', 'email'])!
    const rows = db.prepare(`SELECT name FROM t WHERE ${search.sql} ORDER BY id`).all(...search.params as string[])
    expect(rows.map((row) => row.name)).toEqual(['Bob', 'Bobby'])
    const combined = buildWhere([{ id: '1', column: 'name', op: 'contains', value: 'Bob' }], 'bob', ['name', 'email'])!
    const filtered = db.prepare(`SELECT name FROM t WHERE ${combined.sql} ORDER BY id`).all(...combined.params as string[])
    expect(filtered.map((row) => row.name)).toEqual(['Bob', 'Bobby'])
    db.close()
  })

  it('builds composite-key and rowid updates', () => {
    const pk = rowKeyOf([1, 'a'], ['id', 'name'], ['id', 'name'])
    const update = buildUpdate('t', pk, [['email', 'x@example.com']])
    expect(update?.sql).toBe('UPDATE "t" SET "email" = ? WHERE "id" = ? AND "name" = ?')
    expect(update?.params).toEqual(['x@example.com', 1, 'a'])

    const rowid = rowKeyOf([5], ['id'], [], 9)
    expect(buildUpdate('t', rowid, [['id', 6]])?.sql).toBe('UPDATE "t" SET "id" = ? WHERE rowid = ?')
  })

  it('rejects an update when any original row value changed concurrently', () => {
    const db = new DatabaseSync(':memory:')
    db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT, note TEXT); INSERT INTO t VALUES (1, 'Alice', NULL)")
    const key = rowKeyOf([1, 'Alice', null], ['id', 'name', 'note'], ['id'])
    const update = buildUpdate('t', key, [['name', 'Bob']], [['id', 1], ['name', 'Alice'], ['note', null]])!
    expect(update.sql).toBe('UPDATE "t" SET "name" = ? WHERE "id" = ? AND "name" IS ? AND "note" IS ?')
    expect(update.params).toEqual(['Bob', 1, 'Alice', null])

    db.prepare('UPDATE t SET note = ? WHERE id = ?').run('external', 1)
    const stale = db.prepare(update.sql).run(...update.params as never[])
    expect(stale.changes).toBe(0)
    expect(db.prepare('SELECT name, note FROM t WHERE id = 1').get()).toEqual({ name: 'Alice', note: 'external' })
    db.close()
  })

  it('rejects a delete when the original row changed concurrently', () => {
    const db = new DatabaseSync(':memory:')
    db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO t VALUES (1, 'Alice')")
    const key = rowKeyOf([1, 'Alice'], ['id', 'name'], ['id'])
    const deletion = buildDelete('t', key, [['id', 1], ['name', 'Alice']])!
    expect(deletion.sql).toBe('DELETE FROM "t" WHERE "id" = ? AND "name" IS ?')
    expect(deletion.params).toEqual([1, 'Alice'])

    db.prepare('UPDATE t SET name = ? WHERE id = ?').run('external', 1)
    const stale = db.prepare(deletion.sql).run(...deletion.params as never[])
    expect(stale.changes).toBe(0)
    expect(db.prepare('SELECT COUNT(*) AS count FROM t').get()).toEqual({ count: 1 })
    db.close()
  })

  it('asks the user to reload after an optimistic concurrency conflict', () => {
    expect(() => assertRowsAffected(0)).toThrow(/reload|row_conflict/i)
  })

  it('recognizes conflicts serialized by the worker and remote row-count assertion', () => {
    expect(asRowMutationConflict(new Error('Expected 1 affected row(s), received 0. The row changed since it was loaded.'))?.message).toMatch(/reload|row_conflict/i)
    expect(asRowMutationConflict(new Error('integer overflow'))?.message).toMatch(/reload|row_conflict/i)
    expect(asRowMutationConflict(new Error('UNIQUE constraint failed'))).toBeNull()
  })
})
