// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import type { ParsedTable, SchemaModel } from '../src/shared/development/database/types'
import {
  findTable,
  renameTableInDraft,
  schemaToDiagram,
  syncRelationships,
  type DiagramDraft,
} from '../src/client/features/development/database/diagram'
import { buildDiagramDdl } from '../src/client/features/development/database/diagram-ddl'
import {
  parseCreateIndex,
  parseCreateTable,
  parseIndexesFromSchema,
  rewriteSqlIdentifiers,
} from '../src/client/features/development/database/schema-parse'

interface SchemaObjectRow {
  type: string
  name: string
  tbl_name: string
  sql: string | null
}

function schemaRows(sqlite: DatabaseSync): SchemaObjectRow[] {
  return sqlite.prepare(
    'SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name',
  ).all() as unknown as SchemaObjectRow[]
}

function readSchema(sqlite: DatabaseSync): SchemaModel {
  const objects = schemaRows(sqlite)
  const tables: ParsedTable[] = objects
    .filter((object) => object.type === 'table' && !object.name.startsWith('sqlite_'))
    .map((object) => parseCreateTable(object.sql ?? '') ?? {
      name: object.name,
      sql: object.sql ?? '',
      columns: [],
      tableConstraints: [],
      withoutRowid: false,
      strict: false,
    })
  return {
    tables,
    views: objects
      .filter((object) => object.type === 'view')
      .map((object) => ({ name: object.name, sql: object.sql ?? '', table: object.tbl_name })),
    triggers: objects
      .filter((object) => object.type === 'trigger')
      .map((object) => ({ name: object.name, sql: object.sql ?? '', table: object.tbl_name })),
    indexes: parseIndexesFromSchema(objects),
  }
}

function executePlan(sqlite: DatabaseSync, plan: ReturnType<typeof buildDiagramDdl>): void {
  sqlite.exec('PRAGMA foreign_keys = ON;')
  let current = ''
  try {
    for (const statement of plan.statements) {
      current = statement
      if (/^PRAGMA\s+foreign_key_check\b/i.test(statement.trim())) {
        const violations = sqlite.prepare(statement).all()
        if (violations.length > 0) throw new Error('foreign_key_check returned violations')
        continue
      }
      sqlite.exec(statement)
    }
  } catch (error) {
    if (sqlite.isTransaction) sqlite.exec('ROLLBACK;')
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`${current}: ${message}`, { cause: error })
  }
}

function updateTable(
  draft: DiagramDraft,
  name: string,
  update: (table: NonNullable<ReturnType<typeof findTable>>) => NonNullable<ReturnType<typeof findTable>>,
): DiagramDraft {
  const tables = draft.tables.map((table) => table.id === name ? update(table) : table)
  return syncRelationships({ tables, renames: draft.renames })
}

function addColumn(draft: DiagramDraft, tableName: string, columnName: string): DiagramDraft {
  return updateTable(draft, tableName, (table) => ({
    ...table,
    columns: [...table.columns, {
      id: `new:${tableName}:${columnName}`,
      name: columnName,
      type: 'TEXT',
      notNull: false,
      pk: false,
      pkPosition: 0,
      default: null,
      unique: false,
      check: null,
      collate: null,
      generated: null,
      autoIncrement: false,
    }],
  }))
}

function objectSql(sqlite: DatabaseSync, type: 'table' | 'index' | 'view' | 'trigger', name: string): string {
  const row = sqlite.prepare('SELECT sql FROM sqlite_master WHERE type = ? AND name = ?').get(type, name) as { sql: string }
  return row.sql
}

describe('diagram DDL SQLite execution', () => {
  it.each(['CASCADE', 'SET NULL', 'NO ACTION'])(
    'blocks remote rebuilds with inbound %s foreign keys instead of emitting destructive SQL',
    (action) => {
      const sqlite = new DatabaseSync(':memory:')
      try {
        sqlite.exec(`
          CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT);
          CREATE TABLE orders (
            id INTEGER PRIMARY KEY,
            user_id INTEGER REFERENCES users (id) ON DELETE ${action}
          );
        `)
        const original = readSchema(sqlite)
        const draft = addColumn(schemaToDiagram(original), 'users', 'display_name')
        const plan = buildDiagramDdl(original, draft, {
          views: original.views,
          triggers: original.triggers,
          indexes: original.indexes,
        }, { remote: true })

        expect(plan.status).toBe('manual')
        expect(plan.statements).toEqual([])
        expect(plan.manualReasons).toEqual(expect.arrayContaining([
          expect.objectContaining({ code: 'remote_inbound_foreign_keys', target: 'users' }),
        ]))
        expect(objectSql(sqlite, 'table', 'users')).not.toContain('display_name')
      } finally {
        sqlite.close()
      }
    },
  )

  it('rebuilds a renamed table and updates inbound keys, views and triggers', () => {
    const sqlite = new DatabaseSync(':memory:')
    try {
      sqlite.exec(`
        CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE);
        CREATE TABLE orders (
          id INTEGER PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
          user_email TEXT REFERENCES users (email)
        );
        CREATE TABLE audit (id INTEGER PRIMARY KEY, user_id INTEGER, email TEXT);
        CREATE INDEX idx_users_email ON users (email);
        CREATE VIEW user_view AS SELECT id, email FROM users;
        CREATE VIEW user_names AS SELECT email AS name FROM user_view;
        CREATE TRIGGER orders_audit AFTER INSERT ON orders BEGIN
          INSERT INTO audit (user_id, email) VALUES (NEW.user_id, NEW.user_email);
        END;
        CREATE TRIGGER orders_guard BEFORE INSERT ON orders
        WHEN (SELECT COUNT(*) FROM users WHERE id = NEW.user_id) = 0
        BEGIN SELECT RAISE(ABORT, 'missing user'); END;
        CREATE TRIGGER user_view_insert INSTEAD OF INSERT ON user_view BEGIN
          INSERT INTO users (id, email) VALUES (NEW.id, NEW.email);
        END;
        INSERT INTO users (id, email) VALUES (1, 'a@example.test');
        INSERT INTO orders (id, user_id, user_email) VALUES (1, 1, 'a@example.test');
      `)
      const original = readSchema(sqlite)
      const renamed = renameTableInDraft(schemaToDiagram(original), 'users', 'accounts')
      const draft = updateTable(renamed, 'accounts', (table) => ({
        ...table,
        columns: table.columns.map((column) => column.name === 'email'
          ? { ...column, name: 'mail', notNull: false }
          : column),
      }))
      const plan = buildDiagramDdl(original, draft, {
        views: original.views,
        triggers: original.triggers,
        indexes: original.indexes,
      })

      expect(plan.status).toBe('ready')
      executePlan(sqlite, plan)

      expect(sqlite.prepare('SELECT id, mail FROM accounts').all()).toEqual([{ id: 1, mail: 'a@example.test' }])
      const foreignKeys = sqlite.prepare('PRAGMA foreign_key_list(orders)').all() as unknown as Array<{
        table: string
        from: string
        to: string
      }>
      expect(foreignKeys).toEqual(expect.arrayContaining([
        expect.objectContaining({ table: 'accounts', from: 'user_id', to: 'id' }),
        expect.objectContaining({ table: 'accounts', from: 'user_email', to: 'mail' }),
      ]))
      expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([])
      expect(sqlite.prepare('SELECT name FROM user_names').all()).toEqual([{ name: 'a@example.test' }])
      expect(objectSql(sqlite, 'index', 'idx_users_email')).toContain('ON accounts (mail)')

      sqlite.exec(`INSERT INTO orders (id, user_id, user_email) VALUES (2, 1, 'a@example.test')`)
      expect(sqlite.prepare('SELECT COUNT(*) AS count FROM audit').get()).toEqual({ count: 2 })
      sqlite.exec(`INSERT INTO user_view (id, mail) VALUES (2, 'b@example.test')`)
      expect(sqlite.prepare('SELECT mail FROM accounts WHERE id = 2').get()).toEqual({ mail: 'b@example.test' })
      expect(() => sqlite.exec(`INSERT INTO orders (id, user_id) VALUES (3, 999)`)).toThrow(/missing user/i)
    } finally {
      sqlite.close()
    }
  })

  it('uses native column rename so dependent foreign keys and indexes remain valid', () => {
    const sqlite = new DatabaseSync(':memory:')
    try {
      sqlite.exec(`
        CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT UNIQUE);
        CREATE TABLE orders (id INTEGER PRIMARY KEY, user_email TEXT REFERENCES users (email));
        CREATE INDEX idx_users_email ON users (email);
        CREATE VIEW user_emails AS SELECT email FROM users;
        INSERT INTO users VALUES (1, 'a@example.test');
        INSERT INTO orders VALUES (1, 'a@example.test');
      `)
      const original = readSchema(sqlite)
      const draft = updateTable(schemaToDiagram(original), 'users', (table) => ({
        ...table,
        columns: table.columns.map((column) => column.name === 'email' ? { ...column, name: 'mail' } : column),
      }))
      const plan = buildDiagramDdl(original, draft)

      expect(plan.manualReasons).toEqual([])
      expect(plan.statements).toContain('ALTER TABLE "users" RENAME COLUMN "email" TO "mail";')
      expect(plan.statements.some((statement) => statement.includes('__rebuild'))).toBe(false)
      executePlan(sqlite, plan)

      const foreignKeys = sqlite.prepare('PRAGMA foreign_key_list(orders)').all() as unknown as Array<{ to: string }>
      expect(foreignKeys[0]?.to).toBe('mail')
      expect(sqlite.prepare('SELECT mail FROM user_emails').all()).toEqual([{ mail: 'a@example.test' }])
      expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    } finally {
      sqlite.close()
    }
  })

  it('rolls back a rebuild when foreign_key_check finds existing violations', () => {
    const sqlite = new DatabaseSync(':memory:')
    try {
      sqlite.exec(`
        CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT);
        CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users (id));
        INSERT INTO users VALUES (1, 'a@example.test');
        PRAGMA foreign_keys = OFF;
        INSERT INTO orders VALUES (1, 999);
        PRAGMA foreign_keys = ON;
      `)
      const original = readSchema(sqlite)
      const plan = buildDiagramDdl(original, addColumn(schemaToDiagram(original), 'users', 'display_name'))

      expect(plan.statements).toContain('PRAGMA foreign_key_check;')
      expect(() => executePlan(sqlite, plan)).toThrow(/CHECK|foreign key/i)
      expect(objectSql(sqlite, 'table', 'users')).not.toContain('display_name')
      expect(sqlite.prepare('SELECT id, email FROM users').all()).toEqual([{ id: 1, email: 'a@example.test' }])
      expect(sqlite.prepare('SELECT id FROM orders').all()).toEqual([{ id: 1 }])
    } finally {
      sqlite.close()
    }
  })

  it('round-trips BLOB defaults, keyword identifiers and advanced indexes through a real rebuild', () => {
    const sqlite = new DatabaseSync(':memory:')
    try {
      sqlite.exec(`
        CREATE TABLE "select" (
          "from" INTEGER PRIMARY KEY,
          "default" BLOB DEFAULT X'00',
          "order" TEXT COLLATE NOCASE CHECK ("order" <> '')
        );
        CREATE INDEX idx_sorted ON "select" ("order" COLLATE NOCASE DESC);
        CREATE INDEX idx_expression ON "select" (lower("order")) WHERE "order" IS NOT NULL;
        INSERT INTO "select" ("from", "order") VALUES (1, 'Alpha');
      `)
      const original = readSchema(sqlite)
      expect(original.tables[0]?.columns.find((column) => column.name === 'default')?.default).toBe(`X'00'`)
      const sortedBefore = objectSql(sqlite, 'index', 'idx_sorted')
      const expressionBefore = objectSql(sqlite, 'index', 'idx_expression')
      const plan = buildDiagramDdl(original, addColumn(schemaToDiagram(original), 'select', 'note'))

      executePlan(sqlite, plan)

      const columns = sqlite.prepare('PRAGMA table_info("select")').all() as unknown as Array<{
        name: string
        dflt_value: string
      }>
      expect(columns.find((column) => column.name === 'default')?.dflt_value).toBe(`X'00'`)
      sqlite.exec(`INSERT INTO "select" ("from", "order") VALUES (2, 'Beta')`)
      expect(sqlite.prepare(`SELECT "default" FROM "select" WHERE "from" = 2`).get()).toEqual({
        default: new Uint8Array([0]),
      })
      expect(objectSql(sqlite, 'index', 'idx_sorted')).toBe(sortedBefore)
      expect(objectSql(sqlite, 'index', 'idx_expression')).toBe(expressionBefore)
      expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    } finally {
      sqlite.close()
    }
  })

  it('preserves generated columns, STRICT and the AUTOINCREMENT high-water mark through a rebuild', () => {
    const sqlite = new DatabaseSync(':memory:')
    try {
      sqlite.exec(`
        CREATE TABLE metrics (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          amount INTEGER NOT NULL,
          doubled INTEGER GENERATED ALWAYS AS (amount * 2) STORED
        ) STRICT;
        INSERT INTO metrics (id, amount) VALUES (1, 3), (50, 7);
        DELETE FROM metrics WHERE id = 50;
      `)
      const original = readSchema(sqlite)
      const plan = buildDiagramDdl(original, addColumn(schemaToDiagram(original), 'metrics', 'note'))
      expect(plan.status).toBe('ready')
      executePlan(sqlite, plan)

      expect(sqlite.prepare('SELECT id, amount, doubled FROM metrics').all()).toEqual([{ id: 1, amount: 3, doubled: 6 }])
      expect(objectSql(sqlite, 'table', 'metrics')).toContain('GENERATED ALWAYS AS (amount * 2) STORED')
      expect(objectSql(sqlite, 'table', 'metrics')).toContain('STRICT')
      const result = sqlite.prepare('INSERT INTO metrics (amount) VALUES (11)').run()
      expect(Number(result.lastInsertRowid)).toBe(51)
      expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    } finally {
      sqlite.close()
    }
  })

  it('requires manual handling when a preserved view would reference a removed column', () => {
    const sqlite = new DatabaseSync(':memory:')
    try {
      sqlite.exec(`
        CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT);
        CREATE VIEW user_emails AS SELECT email FROM users;
        INSERT INTO users VALUES (1, 'a@example.test');
      `)
      const original = readSchema(sqlite)
      const draft = updateTable(schemaToDiagram(original), 'users', (table) => ({
        ...table,
        columns: table.columns.filter((column) => column.name !== 'email'),
      }))
      const plan = buildDiagramDdl(original, draft, { views: original.views })

      expect(plan.status).toBe('manual')
      expect(plan.statements).toEqual([])
      expect(plan.manualReasons).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'unsupported_dependency', target: 'user_emails' }),
      ]))
      expect(sqlite.prepare('SELECT email FROM user_emails').all()).toEqual([{ email: 'a@example.test' }])
    } finally {
      sqlite.close()
    }
  })

  it('allows a remote rebuild when no inbound foreign key depends on the table', () => {
    const sqlite = new DatabaseSync(':memory:')
    try {
      sqlite.exec(`
        CREATE TABLE users (id INTEGER PRIMARY KEY);
        CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users (id));
        INSERT INTO users VALUES (1);
        INSERT INTO orders VALUES (1, 1);
      `)
      const original = readSchema(sqlite)
      const plan = buildDiagramDdl(original, addColumn(schemaToDiagram(original), 'orders', 'note'), {}, { remote: true })

      expect(plan.manualReasons).toEqual([])
      expect(plan.status).toBe('ready')
      executePlan(sqlite, plan)
      expect(sqlite.prepare('SELECT id, user_id, note FROM orders').all()).toEqual([{ id: 1, user_id: 1, note: null }])
      expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([])
    } finally {
      sqlite.close()
    }
  })
})

describe('context-aware schema SQL rewriting', () => {
  it('rewrites table and column identifiers without changing declarations, functions, keywords or strings', () => {
    const sql = `CREATE VIEW "select" AS SELECT "select", lower("order"), 'select' FROM "select" WHERE "order" = 'order'`
    const rewritten = rewriteSqlIdentifiers(sql, {
      tables: new Map([['select', 'items']]),
      columns: new Map([['select', 'from_column'], ['order', 'position']]),
    })

    expect(rewritten).toBe(
      `CREATE VIEW "select" AS SELECT "from_column", lower("position"), 'select' FROM "items" WHERE "position" = 'order'`,
    )
    expect(parseCreateIndex('CREATE INDEX idx ON t (lower(name) DESC) WHERE name IS NOT NULL')).toMatchObject({
      columns: [],
      preserveRaw: true,
    })
  })
})
