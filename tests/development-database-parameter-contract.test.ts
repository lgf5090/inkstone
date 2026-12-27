// @vitest-environment node
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import initSqlJs, { type Database as SqlJsDatabase, type SqlJsStatic } from 'sql.js'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { runBatch, runTransaction } from '../src/client/features/development/database/api'
import { RemoteDriver, type StudioDriver } from '../src/client/features/development/database/drivers'
import { buildDelete, buildUpdate, rowKeyOf } from '../src/client/features/development/database/row-ops'
import { loadSchema } from '../src/client/features/development/database/schema-utils'
import { runSqliteQuery, runSqliteTransaction } from '../src/client/features/development/database/sqlite-query'
import { buildTransferPlan } from '../src/client/features/development/database/transfer-ops'
import { executeTursoQuery } from '../src/worker/development/database/turso'
import {
  decodeDatabaseParams,
  encodeDatabaseParams,
  ParamsSchema,
  QuerySchema,
} from '../src/shared/development/database/schemas'
import {
  INKSTONE_BLOB_KEY,
  INKSTONE_INT64_KEY,
  SQLITE_INT64_MAX,
  SQLITE_INT64_MIN,
} from '../src/shared/development/database/types'

const libsql = vi.hoisted(() => ({ createClient: vi.fn() }))
vi.mock('@libsql/client/web', () => ({ createClient: libsql.createClient }))

const CONNECTION_ID = '0123456789abcdefghjkmnpqrs'
const UNSAFE_POSITIVE = 9007199254740993n
const UNSAFE_NEGATIVE = -9007199254740993n
const INT64_MAX = 9223372036854775807n
const require = createRequire(import.meta.url)
const openSqlite: SqlJsDatabase[] = []
const openNodeSqlite: DatabaseSync[] = []
let SQL: SqlJsStatic

beforeAll(async () => {
  const wasmBinary = new Uint8Array(readFileSync(require.resolve('sql.js/dist/sql-wasm.wasm'))).buffer
  SQL = await initSqlJs({ wasmBinary })
})

afterEach(() => {
  for (const db of openSqlite.splice(0)) db.close()
  for (const db of openNodeSqlite.splice(0)) db.close()
  vi.unstubAllGlobals()
  libsql.createClient.mockReset()
})

function localDatabase(): SqlJsDatabase {
  const db = new SQL.Database()
  openSqlite.push(db)
  return db
}

function nodeDatabase(): DatabaseSync {
  const db = new DatabaseSync(':memory:')
  openNodeSqlite.push(db)
  return db
}

function localDriver(db: SqlJsDatabase): StudioDriver {
  return {
    type: 'sqlite',
    label: 'local',
    query: async (sql, params = []) => runSqliteQuery(db, sql, params),
    transaction: async (statements) => runSqliteTransaction(db, statements),
    isDirty: () => false,
    markSaved: () => {},
    close: () => {},
  }
}

function decodeWireParam(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value
  if (INKSTONE_INT64_KEY in value) return BigInt((value as Record<string, unknown>)[INKSTONE_INT64_KEY] as string)
  if (INKSTONE_BLOB_KEY in value) {
    const binary = atob((value as Record<string, unknown>)[INKSTONE_BLOB_KEY] as string)
    return Uint8Array.from(binary, (char) => char.charCodeAt(0))
  }
  throw new Error('Unsupported object parameter')
}

function normalizeWireCell(value: unknown): unknown {
  if (typeof value === 'bigint') {
    return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(value)
      : value.toString()
  }
  if (value instanceof Uint8Array) {
    return { [INKSTONE_BLOB_KEY]: Buffer.from(value).toString('base64') }
  }
  return value
}

function installRemoteServer(db: DatabaseSync) {
  const serve = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const body = JSON.parse(String(init?.body)) as {
      sql?: string
      params?: unknown[]
      statements?: Array<{ sql: string; params?: unknown[] }>
    }
    if (url.endsWith('/query/transaction')) {
      db.exec('BEGIN')
      try {
        for (const statement of body.statements ?? []) {
          db.prepare(statement.sql).run(...(statement.params ?? []).map(decodeWireParam) as never[])
        }
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
      return Response.json({ ok: true, data: { statements: body.statements?.length ?? 0 } })
    }

    const statement = db.prepare(body.sql!)
    const params = (body.params ?? []).map((value) => {
      const decoded = decodeWireParam(value)
      if (typeof decoded === 'boolean') return BigInt(Number(decoded))
      if (typeof decoded === 'number' && Number.isSafeInteger(decoded)) return BigInt(decoded)
      return decoded
    }) as never[]
    const read = /^\s*(?:select|pragma|explain|values)\b/i.test(body.sql!) || /\breturning\b/i.test(body.sql!)
    if (read) {
      statement.setReadBigInts(true)
      const result = statement.all(...params)
      const columns = statement.columns().map((column) => column.name)
      return Response.json({
        ok: true,
        data: {
          columns,
          rows: result.map((row) => columns.map((column) => normalizeWireCell(row[column]))),
          durationMs: 0,
        },
      })
    }
    const result = statement.run(...params)
    return Response.json({
      ok: true,
      data: { columns: [], rows: [], rowsAffected: Number(result.changes), durationMs: 0 },
    })
  }
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    try {
      return await serve(input, init)
    } catch (error) {
      return Response.json({
        error: { code: 'unknown', message: error instanceof Error ? error.message : String(error) },
      }, { status: 400 })
    }
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

type DriverKind = 'sqlite' | 'd1' | 'turso'

async function seedContractSchema(driver: StudioDriver): Promise<void> {
  for (const statement of SCHEMA_SQL.split(';').map((sql) => sql.trim()).filter(Boolean)) {
    try {
      await driver.query(statement)
    } catch (error) {
      const detail = (error as { serverMessage?: string }).serverMessage
      throw new Error(`Seeding contract schema failed: ${detail ?? String(error)}`, { cause: error })
    }
  }
}

function contractDriver(kind: DriverKind): { driver: StudioDriver; fetchMock?: ReturnType<typeof installRemoteServer> } {
  if (kind === 'sqlite') return { driver: localDriver(localDatabase()) }
  const fetchMock = installRemoteServer(nodeDatabase())
  return {
    driver: new RemoteDriver(CONNECTION_ID, kind, kind),
    fetchMock,
  }
}

const SCHEMA_SQL = `
  CREATE TABLE integers (id INTEGER PRIMARY KEY, value INTEGER, real_value REAL);
  INSERT INTO integers VALUES
    (9007199254740993, 9007199254740993, 9007199254740993.0),
    (-9007199254740993, -9007199254740993, -9007199254740993.0),
    (9223372036854775807, 9223372036854775807, 9223372036854775807.0);
`

describe.each<DriverKind>(['sqlite', 'd1', 'turso'])('%s parameter and schema contract', (kind) => {
  it('returns unsafe SQLite INTEGER values as exact decimal text without changing REAL values', async () => {
    const { driver } = contractDriver(kind)
    await seedContractSchema(driver)
    const result = await driver.query('SELECT id, value, real_value FROM integers ORDER BY id')

    expect(result.rows).toEqual([
      ['-9007199254740993', '-9007199254740993', -9007199254740993],
      ['9007199254740993', '9007199254740993', 9007199254740993],
      ['9223372036854775807', '9223372036854775807', 9223372036854775807],
    ])
    expect(result.rows.flat().filter((value) => typeof value === 'number' && !Number.isSafeInteger(value))).toEqual([
      -9007199254740993,
      9007199254740993,
      Number(INT64_MAX),
    ])
  })

  it('binds bigint parameters as int64 and returns their exact text', async () => {
    const { driver } = contractDriver(kind)
    const result = await driver.query(
      'SELECT typeof(?) AS storage, CAST(? AS TEXT) AS exact, ? AS value',
      [UNSAFE_POSITIVE, UNSAFE_NEGATIVE, INT64_MAX],
    )

    expect(result.rows).toEqual([['integer', '-9007199254740993', '9223372036854775807']])
  })

  it('keeps safe integer numbers as INTEGER and unsafe JS numbers as REAL', async () => {
    const { driver } = contractDriver(kind)
    const result = await driver.query(
      'SELECT typeof(?) AS small, typeof(?) AS wide, typeof(?) AS approximate',
      [42, 2_147_483_648, Number(UNSAFE_POSITIVE)],
    )

    expect(result.rows).toEqual([['integer', 'integer', 'real']])
  })

  it('rejects bigint values outside the signed SQLite int64 range before execution', async () => {
    const { driver, fetchMock } = contractDriver(kind)
    for (const value of [SQLITE_INT64_MIN - 1n, SQLITE_INT64_MAX + 1n]) {
      await expect(Promise.resolve().then(() => driver.query('SELECT ?', [value]))).rejects.toThrow(/64-bit/i)
    }
    if (fetchMock) expect(fetchMock).not.toHaveBeenCalled()
  })

  it('normalizes boolean and undefined while preserving strings and finite numbers', async () => {
    const { driver } = contractDriver(kind)
    const result = await driver.query(
      'SELECT typeof(?) AS storage, ? AS enabled, ? IS NULL AS missing, ? AS text, ? AS real_value',
      [true, false, undefined, '001', 1.25],
    )

    expect(result.rows).toEqual([['integer', 0, 1, '001', 1.25]])
  })

  it('rejects object parameters before executing a query', async () => {
    const { driver, fetchMock } = contractDriver(kind)
    await expect(Promise.resolve().then(() => driver.query('SELECT ?', [{ value: 1 }]))).rejects.toThrow(/parameter|object/i)
    if (fetchMock) expect(fetchMock).not.toHaveBeenCalled()
  })

  it('updates and deletes a row through an unsafe INTEGER primary key', async () => {
    const { driver } = contractDriver(kind)
    await seedContractSchema(driver)
    const selected = await driver.query('SELECT id, value FROM integers WHERE id = ?', [UNSAFE_POSITIVE])
    const key = rowKeyOf(selected.rows[0]!, selected.columns, ['id'])
    const update = buildUpdate('integers', key, [['value', 42]])!
    const remove = buildDelete('integers', key)!

    await driver.transaction([update])
    expect((await driver.query('SELECT id, value FROM integers WHERE id = ?', [UNSAFE_POSITIVE])).rows).toEqual([
      ['9007199254740993', 42],
    ])
    await driver.transaction([remove])
    expect((await driver.query('SELECT COUNT(*) AS count FROM integers WHERE id = ?', [UNSAFE_POSITIVE])).rows).toEqual([[0]])
  })

  it('updates and deletes a row through a BLOB primary key', async () => {
    const { driver } = contractDriver(kind)
    await driver.query("CREATE TABLE blobs (id BLOB PRIMARY KEY, value TEXT) WITHOUT ROWID")
    await driver.query("INSERT INTO blobs VALUES (X'000102FF', 'before')")
    const selected = await driver.query('SELECT id, value FROM blobs')
    const key = rowKeyOf(selected.rows[0]!, selected.columns, ['id'])
    const update = buildUpdate('blobs', key, [['value', 'after']])!
    const remove = buildDelete('blobs', key)!

    await driver.transaction([update])
    expect((await driver.query('SELECT value FROM blobs')).rows).toEqual([['after']])
    await driver.transaction([remove])
    expect((await driver.query('SELECT COUNT(*) AS count FROM blobs')).rows).toEqual([[0]])
  })

  it('enforces the D1 100-parameter limit before fetch and accepts the boundary', async () => {
    const { driver, fetchMock } = contractDriver(kind)
    const sqlFor = (count: number) => `SELECT ${Array.from({ length: count }, (_, index) => `? AS p${index}`).join(', ')}`
    const paramsFor = (count: number) => Array.from({ length: count }, (_, index) => index + 1)

    if (kind === 'd1') {
      expect(() => driver.query(sqlFor(101), paramsFor(101))).toThrow(/at most 100|100.*parameters|d1_parameter_limit/i)
      expect(fetchMock).not.toHaveBeenCalled()
    }
    const result = await driver.query(sqlFor(100), paramsFor(100))
    expect(result.rows[0]).toHaveLength(100)
    expect(result.rows[0]?.[0]).toBe(1)
    expect(result.rows[0]?.[99]).toBe(100)
  })
})

describe('remote parameter wire encoding', () => {
  it.each(['d1', 'turso'] as const)('encodes bigint and BLOB wrappers safely for %s', async (kind) => {
    const { driver, fetchMock } = contractDriver(kind)
    const blob = new Uint8Array([0, 1, 2, 255])
    await driver.query('SELECT ?, ?, ?, ?, ?, ?', [
      null,
      '9007199254740993',
      1.5,
      true,
      UNSAFE_POSITIVE,
      blob,
    ])

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const init = fetchMock!.mock.calls[0]?.[1]
    const body = JSON.parse(String(init?.body)) as { params: unknown[] }
    expect(body.params).toEqual([
      null,
      '9007199254740993',
      1.5,
      true,
      { [INKSTONE_INT64_KEY]: '9007199254740993' },
      { [INKSTONE_BLOB_KEY]: 'AAEC/w==' },
    ])
  })

  it('reverses a returned BLOB wrapper when it becomes a write parameter', async () => {
    const { driver, fetchMock } = contractDriver('turso')
    await driver.query('CREATE TABLE blobs (id BLOB PRIMARY KEY, value TEXT) WITHOUT ROWID')
    await driver.query("INSERT INTO blobs VALUES (X'000102FF', 'before')")
    const selected = await driver.query('SELECT id FROM blobs')
    const key = rowKeyOf(selected.rows[0]!, selected.columns, ['id'])
    await driver.transaction([buildUpdate('blobs', key, [['value', 'after']])!])

    const transactionCall = fetchMock!.mock.calls.find(([, init]) => String(init?.body).includes('"statements"'))
    expect(transactionCall).toBeDefined()
    const body = JSON.parse(String(transactionCall?.[1]?.body)) as {
      statements: Array<{ params: unknown[] }>
    }
    expect(body.statements[0]?.params[1]).toEqual({ [INKSTONE_BLOB_KEY]: 'AAEC/w==' })
    expect((await driver.query('SELECT value FROM blobs')).rows).toEqual([['after']])
  })

  it('encodes parameters in batch and transaction API payloads', async () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true, data: { results: [], statements: 1 } }))
    vi.stubGlobal('fetch', fetchMock)
    const statements = [{
      sql: 'SELECT ?, ?',
      params: [UNSAFE_POSITIVE, new Uint8Array([1, 2, 3])],
    }]

    await runBatch(CONNECTION_ID, statements)
    await runTransaction(CONNECTION_ID, statements)

    expect(fetchMock).toHaveBeenCalledTimes(2)
    for (const [, init] of fetchMock.mock.calls as unknown as Array<[string, RequestInit]>) {
      const body = JSON.parse(String(init.body)) as { statements: Array<{ params: unknown[] }> }
      expect(body.statements[0]?.params).toEqual([
        { [INKSTONE_INT64_KEY]: '9007199254740993' },
        { [INKSTONE_BLOB_KEY]: 'AQID' },
      ])
    }
  })

  it('checks every D1 transaction statement before starting the request', async () => {
    const driver = new RemoteDriver(CONNECTION_ID, 'd1', 'D1')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const statements = [
      { sql: 'SELECT ?', params: [1] },
      { sql: 'SELECT ?, ?', params: Array.from({ length: 101 }, () => 1) },
    ]

    await expect(driver.transaction(statements)).rejects.toThrow(/d1_parameter_limit|at most 100|100.*parameters/i)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('local int64 edit and migration boundaries', () => {
  it('casts repeated named and numbered bigint placeholders without touching literals or comments', () => {
    const db = localDatabase()
    const result = runSqliteQuery(
      db,
      "SELECT ':id' AS literal, /* ? */ typeof(:id) AS named, CAST(:id AS TEXT) AS exact, typeof(?2) AS numbered",
      [UNSAFE_POSITIVE, 7],
    )

    expect(result.rows).toEqual([[':id', 'integer', '9007199254740993', 'integer']])
  })

  it('reads exact int64 values from RETURNING without executing the write twice', () => {
    const db = localDatabase()
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY)')
    const result = runSqliteQuery(db, 'INSERT INTO t VALUES (?) RETURNING id', [SQLITE_INT64_MIN])

    expect(result.rows).toEqual([['-9223372036854775808']])
    expect(result.rowsAffected).toBe(1)
    expect(runSqliteQuery(db, 'SELECT COUNT(*) AS count FROM t').rows).toEqual([[1]])
  })

  it('marks exact int64 text columns in local query metadata', () => {
    const db = localDatabase()
    db.exec(SCHEMA_SQL)
    const result = runSqliteQuery(db, 'SELECT id, real_value FROM integers ORDER BY id')

    expect(result.meta).toEqual({ int64Columns: [0] })
    expect(result.rows.map((row) => row[0])).toEqual([
      '-9007199254740993',
      '9007199254740993',
      '9223372036854775807',
    ])
  })

  it('stores exact bigint parameters and rolls back when a later parameter is invalid', async () => {
    const db = localDatabase()
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY)')
    const driver = localDriver(db)

    await driver.transaction([
      { sql: 'INSERT INTO t VALUES (?)', params: [UNSAFE_POSITIVE] },
      { sql: 'INSERT INTO t VALUES (?)', params: [UNSAFE_NEGATIVE] },
      { sql: 'INSERT INTO t VALUES (?)', params: [INT64_MAX] },
    ])
    expect((await driver.query('SELECT id FROM t ORDER BY id')).rows).toEqual([
      ['-9007199254740993'],
      ['9007199254740993'],
      ['9223372036854775807'],
    ])

    await expect(driver.transaction([
      { sql: 'INSERT INTO t VALUES (?)', params: [42n] },
      { sql: 'INSERT INTO t VALUES (?)', params: [{ invalid: true }] },
    ])).rejects.toThrow(/parameter|object/i)
    expect((await driver.query('SELECT COUNT(*) AS count FROM t')).rows).toEqual([[3]])
  })

  it('builds and applies a lossless local data migration for unsafe INTEGER keys', async () => {
    const source = localDriver(localDatabase())
    await seedContractSchema(source)
    const schema = await loadSchema(source)
    const plan = await buildTransferPlan(source, schema, ['integers'], {
      includeStructure: false,
      includeData: true,
    })
    const insertSql = plan.statements.find((statement) => statement.sql.startsWith('INSERT INTO'))!.sql
    expect(insertSql).toContain("'9007199254740993'")
    expect(insertSql).toContain("'-9007199254740993'")
    expect(insertSql).toContain("'9223372036854775807'")
    expect(insertSql).not.toMatch(/VALUES \(-?9007199254740992,/)

    const target = localDriver(localDatabase())
    await target.query('CREATE TABLE integers (id INTEGER PRIMARY KEY, value INTEGER, real_value REAL)')
    await target.transaction(plan.statements)
    expect((await target.query('SELECT id FROM integers ORDER BY id')).rows).toEqual([
      ['-9007199254740993'],
      ['9007199254740993'],
      ['9223372036854775807'],
    ])
  })
})

describe('shared database parameter codec', () => {
  it('round-trips every supported value, normalizing undefined to null', () => {
    const values = [null, '001', 1.25, true, false, SQLITE_INT64_MIN, INT64_MAX, new Uint8Array([0, 255]), undefined]
    const encoded = encodeDatabaseParams(values)

    expect(encoded).toEqual([
      null,
      '001',
      1.25,
      true,
      false,
      { [INKSTONE_INT64_KEY]: '-9223372036854775808' },
      { [INKSTONE_INT64_KEY]: '9223372036854775807' },
      { [INKSTONE_BLOB_KEY]: 'AP8=' },
      null,
    ])
    expect(decodeDatabaseParams(encoded)).toEqual([
      null,
      '001',
      1.25,
      true,
      false,
      SQLITE_INT64_MIN,
      INT64_MAX,
      new Uint8Array([0, 255]),
      null,
    ])
    expect(ParamsSchema.parse(encoded)).toEqual(decodeDatabaseParams(encoded))
  })

  it('decodes wire wrappers at the server schema boundary before Turso binding', async () => {
    const execute = vi.fn(async () => ({ columns: [], rows: [], rowsAffected: 0 }))
    const close = vi.fn()
    libsql.createClient.mockReturnValue({ execute, batch: vi.fn(), close })
    const body = QuerySchema.parse({
      connectionId: CONNECTION_ID,
      sql: 'SELECT ?, ?',
      params: [
        { [INKSTONE_INT64_KEY]: '9007199254740993' },
        { [INKSTONE_BLOB_KEY]: 'AAEC/w==' },
      ],
    })

    await executeTursoQuery({
      url: 'libsql://demo.turso.io',
      token: 'test-token',
      sql: body.sql,
      params: body.params,
    })

    expect(execute).toHaveBeenCalledWith({
      sql: 'SELECT ?, ?',
      args: [UNSAFE_POSITIVE, new Uint8Array([0, 1, 2, 255])],
    })
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('rejects unsupported values, malformed wrappers and non-finite numbers with an index', () => {
    for (const params of [
      [{ value: 1 }],
      [Number.NaN],
      [Number.POSITIVE_INFINITY],
      [new ArrayBuffer(1)],
      [{ [INKSTONE_BLOB_KEY]: 'not base64' }],
      [{ [INKSTONE_BLOB_KEY]: 'AQID', extra: true }],
      [{ [INKSTONE_INT64_KEY]: '9223372036854775808' }],
      [{ [INKSTONE_INT64_KEY]: '01' }],
    ]) {
      expect(() => encodeDatabaseParams(params)).toThrow(/index 0/i)
      expect(ParamsSchema.safeParse(params).success).toBe(false)
    }
  })
})
