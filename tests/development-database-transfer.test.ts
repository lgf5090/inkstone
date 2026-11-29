// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QueryResult, SchemaModel } from '../src/shared/development/database/types'
import { parseCreateTable } from '../src/client/features/development/database/schema-parse'
import { loadSchema } from '../src/client/features/development/database/schema-utils'
import type { StudioDriver } from '../src/client/features/development/database/drivers'
import {
  buildDatabaseDump,
  buildTransferPlan,
  DataTransferCancelledError,
  insertRowsInChunks,
  selectMigrationObjects,
} from '../src/client/features/development/database/transfer-ops'

const databases: DatabaseSync[] = []

afterEach(() => {
  for (const database of databases.splice(0)) database.close()
})

function memoryDatabase(): DatabaseSync {
  const database = new DatabaseSync(':memory:')
  databases.push(database)
  return database
}

function sqliteDriver(database: DatabaseSync, onQuery?: (sql: string, params: unknown[]) => void): StudioDriver {
  return {
    type: 'sqlite',
    label: 'test',
    query: async (sql, params = []) => {
      onQuery?.(sql, params)
      const statement = database.prepare(sql)
      const columns = statement.columns().map((column) => column.name)
      const rows = statement.all(...(params as never[])).map((row) => columns.map((column) => row[column]))
      return { columns, rows: rows as unknown[][], durationMs: 0 }
    },
    transaction: async (statements) => {
      database.exec('BEGIN')
      try {
        for (const statement of statements) database.exec(statement.sql)
        database.exec('COMMIT')
      } catch (error) {
        database.exec('ROLLBACK')
        throw error
      }
    },
    isDirty: () => false,
    markSaved: () => undefined,
    close: () => undefined,
  }
}

function fakeDriver(query: (sql: string, params?: unknown[]) => Promise<QueryResult>): StudioDriver {
  return {
    type: 'sqlite',
    label: 'fake',
    query,
    transaction: async () => undefined,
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

function singleTableSchema(): SchemaModel {
  return {
    tables: [table('CREATE TABLE t (id INTEGER PRIMARY KEY, value TEXT)')],
    views: [],
    triggers: [],
    indexes: [],
  }
}

describe('database transfer and dump integrity', () => {
  it('creates tables first, transfers parents before children, and closes view/trigger dependencies', async () => {
    const database = memoryDatabase()
    database.exec(`
      CREATE TABLE parent (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT);
      CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id));
      CREATE TABLE unrelated (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id));
      CREATE TABLE audit (id INTEGER PRIMARY KEY, child_id INTEGER);
      CREATE INDEX idx_child_parent ON child(parent_id);
      INSERT INTO parent(name) VALUES ('one');
      INSERT INTO child VALUES (1, 1);
      INSERT INTO unrelated VALUES (1, 1);
      CREATE VIEW v_child AS SELECT id, parent_id FROM child;
      CREATE VIEW v_nested AS SELECT id FROM v_child;
      CREATE VIEW v_constant AS SELECT 1 AS id;
      CREATE TRIGGER trg_child AFTER INSERT ON child BEGIN INSERT INTO audit(child_id) VALUES (NEW.id); END;
      CREATE TRIGGER trg_unrelated AFTER INSERT ON unrelated BEGIN SELECT NEW.id FROM parent; END;
    `)
    const schema = await loadSchema(sqliteDriver(database))
    const plan = await buildTransferPlan(sqliteDriver(database), schema, ['child', 'parent'], {
      includeStructure: true,
      includeData: true,
    })
    const sql = plan.statements.map((statement) => statement.sql)
    const text = sql.join('\n')

    expect(plan.tableOrder).toEqual(['parent', 'child'])
    expect(text.indexOf('CREATE TABLE parent')).toBeLessThan(text.indexOf('CREATE TABLE child'))
    expect(text.indexOf('INSERT INTO "parent"')).toBeLessThan(text.indexOf('INSERT INTO "child"'))
    expect(text).toContain('CREATE INDEX idx_child_parent')
    expect(text).toContain('CREATE VIEW v_child')
    expect(text).toContain('CREATE VIEW v_nested')
    expect(text.indexOf('CREATE VIEW v_child')).toBeLessThan(text.indexOf('CREATE VIEW v_nested'))
    expect(text).toContain('CREATE TRIGGER trg_child')
    expect(text).not.toContain('CREATE TABLE unrelated')
    expect(text).not.toContain('CREATE TRIGGER trg_unrelated')
    expect(text).not.toContain('CREATE VIEW v_constant')
    expect(text).toContain('DELETE FROM "sqlite_sequence"')
    expect(text).toContain("INSERT INTO \"sqlite_sequence\" (\"name\", \"seq\") VALUES ('parent', 1)")
    expect(plan.rowsByTable.get('parent')).toBe(1)
    expect(plan.rowsByTable.get('child')).toBe(1)
  })

  it('uses real view dependencies and ignores CTE names that shadow tables', () => {
    const model: SchemaModel = {
      tables: [
        table('CREATE TABLE selected (id INTEGER PRIMARY KEY)'),
        table('CREATE TABLE shadow (id INTEGER PRIMARY KEY)'),
      ],
      views: [
        { name: 'quoted', sql: 'CREATE VIEW "quoted" AS SELECT * FROM "selected"' },
        { name: 'cte', sql: 'CREATE VIEW cte AS WITH shadow AS (SELECT 1 AS id) SELECT id FROM shadow' },
        { name: 'nested', sql: 'CREATE VIEW nested AS SELECT * FROM "quoted"' },
      ],
      triggers: [],
      indexes: [],
    }
    expect(selectMigrationObjects(model, ['selected']).views.map((view) => view.name)).toEqual(['quoted', 'nested'])
  })

  it('rejects foreign-key cycles before reading or writing data', async () => {
    const query = vi.fn(async () => ({ columns: [], rows: [], durationMs: 0 }))
    const schema: SchemaModel = {
      tables: [
        table('CREATE TABLE a (id INTEGER PRIMARY KEY, b_id INTEGER REFERENCES b(id))'),
        table('CREATE TABLE b (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a(id))'),
      ],
      views: [],
      triggers: [],
      indexes: [],
    }
    await expect(buildTransferPlan(fakeDriver(query), schema, ['a', 'b'], {
      includeStructure: false,
      includeData: true,
    })).rejects.toThrow(/foreign-key cycle/i)
    expect(query).not.toHaveBeenCalled()
  })

  it('allows structure-only transfers and dumps for cyclic foreign keys', async () => {
    const model: SchemaModel = {
      tables: [
        table('CREATE TABLE a (id INTEGER PRIMARY KEY, b_id INTEGER REFERENCES b(id))'),
        table('CREATE TABLE b (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a(id))'),
      ],
      views: [],
      triggers: [],
      indexes: [],
    }
    const driver = fakeDriver(async () => ({ columns: [], rows: [], durationMs: 0 }))
    const transfer = await buildTransferPlan(driver, model, ['a', 'b'], {
      includeStructure: true,
      includeData: false,
    })
    expect(transfer.statements).toHaveLength(2)
    const dump = await buildDatabaseDump(driver, model, {
      includeStructure: true,
      includeData: false,
      includeObjects: false,
      dropFirst: false,
    })
    expect(dump.sql).toContain('CREATE TABLE a')
    expect(dump.sql).toContain('CREATE TABLE b')
  })

  it('uses keyset pagination instead of OFFSET and transfers the final partial page', async () => {
    const source = memoryDatabase()
    source.exec(`
      CREATE TABLE t (id INTEGER PRIMARY KEY, value TEXT);
      WITH RECURSIVE numbers(id) AS (VALUES(1) UNION ALL SELECT id + 1 FROM numbers WHERE id < 501)
      INSERT INTO t SELECT id, CAST(id AS TEXT) FROM numbers;
    `)
    const queries: Array<{ sql: string; params: unknown[] }> = []
    const schema = await loadSchema(sqliteDriver(source))
    const plan = await buildTransferPlan(sqliteDriver(source, (sql, params) => queries.push({ sql, params })), schema, ['t'], {
      includeStructure: false,
      includeData: true,
    })
    const pages = queries.filter((query) => query.sql.startsWith('SELECT') && query.sql.includes('FROM "t"'))

    expect(pages).toHaveLength(2)
    expect(pages.every((page) => !/OFFSET/i.test(page.sql))).toBe(true)
    expect(pages[1]?.sql).toMatch(/WHERE .* > \?/)
    expect(pages[1]?.params).toEqual([500])
    expect(plan.rowsByTable.get('t')).toBe(501)

    const target = memoryDatabase()
    target.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, value TEXT)')
    for (const statement of plan.statements) target.exec(statement.sql)
    expect(target.prepare('SELECT COUNT(*) AS count FROM t').get()).toEqual({ count: 501 })
  })

  it('rejects a short page marked truncated for transfer and dump', async () => {
    const schema = singleTableSchema()
    const driver = fakeDriver(async () => ({ columns: ['id'], rows: [[1]], durationMs: 0, truncated: true }))
    await expect(buildTransferPlan(driver, schema, ['t'], {
      includeStructure: false,
      includeData: true,
    })).rejects.toThrow(/truncated/i)
    await expect(buildDatabaseDump(driver, schema, {
      includeStructure: false,
      includeData: true,
      includeObjects: false,
      dropFirst: false,
    })).rejects.toThrow(/truncated/i)
  })

  it('rejects an incomplete schema instead of reporting a complete operation', async () => {
    const query = vi.fn(async () => ({ columns: [], rows: [], durationMs: 0 }))
    const driver = fakeDriver(query)
    const schema = { ...singleTableSchema(), truncated: true }
    await expect(buildTransferPlan(driver, schema, ['t'], {
      includeStructure: true,
      includeData: true,
    })).rejects.toThrow(/schema.*truncated/i)
    await expect(buildDatabaseDump(driver, schema, {
      includeStructure: true,
      includeData: true,
      includeObjects: true,
      dropFirst: false,
    })).rejects.toThrow(/schema.*truncated/i)
    expect(query).not.toHaveBeenCalled()
  })

  it('rejects missing CREATE statements instead of emitting an incomplete structure dump', async () => {
    const model = singleTableSchema()
    model.tables[0]!.sql = ''
    const driver = fakeDriver(async () => ({ columns: [], rows: [], durationMs: 0 }))
    await expect(buildDatabaseDump(driver, model, {
      includeStructure: true,
      includeData: false,
      includeObjects: false,
      dropFirst: false,
    })).rejects.toThrow(/no create statement/i)
    await expect(buildTransferPlan(driver, model, ['t'], {
      includeStructure: true,
      includeData: false,
    })).rejects.toThrow(/no create statement/i)
  })

  it('fails rather than slicing rows when per-table or total row budgets are exceeded', async () => {
    const database = memoryDatabase()
    database.exec("CREATE TABLE t (id INTEGER PRIMARY KEY); INSERT INTO t VALUES (1), (2);")
    const schema = await loadSchema(sqliteDriver(database))
    const driver = sqliteDriver(database)
    await expect(buildTransferPlan(driver, schema, ['t'], {
      includeStructure: false,
      includeData: true,
      budget: { maxRowsPerTable: 1 },
    })).rejects.toThrow(/row budget/i)
    await expect(buildTransferPlan(driver, schema, ['t'], {
      includeStructure: false,
      includeData: true,
      budget: { maxTotalRows: 1 },
    })).rejects.toThrow(/total row budget/i)
    await expect(buildDatabaseDump(driver, schema, {
      includeStructure: false,
      includeData: true,
      includeObjects: false,
      dropFirst: false,
      budget: { maxRowsPerTable: 1 },
    })).rejects.toThrow(/row budget/i)
    await expect(buildDatabaseDump(driver, schema, {
      includeStructure: false,
      includeData: true,
      includeObjects: false,
      dropFirst: false,
      budget: { maxTotalRows: 1 },
    })).rejects.toThrow(/total row budget/i)
  })

  it('enforces total byte and statement budgets before a transfer can commit', async () => {
    const database = memoryDatabase()
    database.exec("CREATE TABLE t (id INTEGER PRIMARY KEY); INSERT INTO t VALUES (1);")
    const schema = await loadSchema(sqliteDriver(database))
    const driver = sqliteDriver(database)
    await expect(buildTransferPlan(driver, schema, ['t'], {
      includeStructure: false,
      includeData: true,
      budget: { maxBytes: 1 },
    })).rejects.toThrow(/byte budget/i)
    await expect(buildTransferPlan(driver, schema, ['t'], {
      includeStructure: true,
      includeData: true,
      budget: { maxStatements: 1 },
    })).rejects.toThrow(/statement budget/i)
    await expect(buildDatabaseDump(driver, schema, {
      includeStructure: true,
      includeData: true,
      includeObjects: true,
      dropFirst: false,
      budget: { maxBytes: 1 },
    })).rejects.toThrow(/byte budget/i)
    await expect(buildDatabaseDump(driver, schema, {
      includeStructure: false,
      includeData: true,
      includeObjects: false,
      dropFirst: false,
      budget: { maxStatements: 1 },
    })).rejects.toThrow(/statement budget/i)
  })

  it('honors cancellation while reading and never returns a successful plan', async () => {
    const database = memoryDatabase()
    database.exec("CREATE TABLE t (id INTEGER PRIMARY KEY); INSERT INTO t VALUES (1);")
    const schema = await loadSchema(sqliteDriver(database))
    let reads = 0
    const driver = sqliteDriver(database, () => { reads += 1 })
    const shouldCancel = () => reads > 0
    await expect(buildTransferPlan(driver, schema, ['t'], {
      includeStructure: false,
      includeData: true,
      shouldCancel,
    })).rejects.toBeInstanceOf(DataTransferCancelledError)
    expect(reads).toBe(1)

    reads = 0
    await expect(buildDatabaseDump(driver, schema, {
      includeStructure: false,
      includeData: true,
      includeObjects: false,
      dropFirst: false,
      shouldCancel,
    })).rejects.toBeInstanceOf(DataTransferCancelledError)
    expect(reads).toBe(1)
  })

  it('preserves sqlite_sequence in dumps so restored AUTOINCREMENT values do not regress', async () => {
    const source = memoryDatabase()
    source.exec(`
      CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT);
      INSERT INTO items(name) VALUES ('one'), ('two');
      DELETE FROM items WHERE id = 2;
    `)
    const schema = await loadSchema(sqliteDriver(source))
    const dump = await buildDatabaseDump(sqliteDriver(source), schema, {
      includeStructure: true,
      includeData: true,
      includeObjects: true,
      dropFirst: false,
    })

    expect(dump.sql).toContain('DELETE FROM "sqlite_sequence"')
    expect(dump.sql).toContain("INSERT INTO \"sqlite_sequence\" (\"name\", \"seq\") VALUES ('items', 2)")
    const restored = memoryDatabase()
    restored.exec(dump.sql)
    restored.exec("INSERT INTO items(name) VALUES ('three')")
    expect(restored.prepare('SELECT id FROM items ORDER BY id').all()).toEqual([{ id: 1 }, { id: 3 }])
  })

  it('does not retry an uncertain failed chunk row by row', async () => {
    const query = vi.fn(async () => { throw new Error('network outcome unknown') })
    const progress = vi.fn()
    const outcome = await insertRowsInChunks(fakeDriver(query), 't', ['id'], [[1], [2], [3]], progress)

    expect(query).toHaveBeenCalledTimes(1)
    expect(outcome.inserted).toBe(0)
    expect(outcome.failed).toBe(3)
    expect(outcome.errors).toEqual(['network outcome unknown'])
    expect(progress).toHaveBeenCalledWith(3)
  })
})
