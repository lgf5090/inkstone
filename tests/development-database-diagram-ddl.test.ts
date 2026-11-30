import { describe, expect, it } from 'vitest'
import type { ParsedTable, SchemaModel } from '../src/shared/development/database/types'
import {
  buildRelationships,
  findTable,
  renameTableInDraft,
  schemaToDiagram,
  syncRelationships,
  type DiagramDraft,
} from '../src/client/features/development/database/diagram'
import { buildDefinitionDdl, buildDiagramDdl } from '../src/client/features/development/database/diagram-ddl'
import type { DiagramConstraint } from '../src/client/features/development/database/constraints'
import { parseCreateTable } from '../src/client/features/development/database/schema-parse'

function table(sql: string): ParsedTable {
  const parsed = parseCreateTable(sql)
  if (!parsed) throw new Error(`could not parse ${sql}`)
  return parsed
}

const USERS = table('CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE)')
const ORDERS = table(
  'CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users (id) ON DELETE CASCADE, code TEXT, CONSTRAINT uq_code UNIQUE (code))',
)
const TAGS = table('CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT)')

function schema(overrides: Partial<SchemaModel> = {}): SchemaModel {
  return {
    tables: [USERS, ORDERS, TAGS],
    views: [],
    triggers: [],
    indexes: [
      { name: 'idx_orders_code', unique: false, columns: ['code'], origin: 'c', sql: 'CREATE INDEX idx_orders_code ON orders (code)', table: 'orders' },
    ],
    ...overrides,
  }
}

function draftOf(base: SchemaModel = schema()): DiagramDraft {
  return schemaToDiagram(base)
}

function updateTable(draft: DiagramDraft, name: string, update: (table: NonNullable<ReturnType<typeof findTable>>) => NonNullable<ReturnType<typeof findTable>>): DiagramDraft {
  const tables = draft.tables.map((table) => (table.id === name ? update(table) : table))
  return syncRelationships({ tables, relationships: [], ...(draft.renames ? { renames: draft.renames } : {}) })
}

describe('buildDiagramDdl', () => {
  it('returns no statements when the draft matches the schema', () => {
    const plan = buildDiagramDdl(schema(), draftOf())
    expect(plan.statements).toEqual([])
    expect(plan.warnings).toEqual([])
    expect(plan.summary).toEqual({
      createdTables: 0,
      rebuiltTables: 0,
      droppedTables: 0,
      createdIndexes: 0,
      droppedIndexes: 0,
    })
  })

  it('creates new tables with foreign keys and indexes', () => {
    const base = schema({ tables: [USERS, ORDERS] })
    const draft = draftOf(schema())
    const tables = draft.tables.filter((table) => table.id !== 'tags')
    const tags = findTable(draft, 'tags')!
    tables.push({
      ...tags,
      constraints: [{
        id: 'new-fk',
        kind: 'foreign-key',
        raw: '',
        columns: ['id'],
        refTable: 'users',
        refColumns: ['id'],
        onUpdate: 'NO ACTION',
        onDelete: 'SET NULL',
      }],
      indexes: [{ id: 'new-index', name: 'idx_tags_id', unique: true, columns: ['id'], raw: null }],
    })
    const next = syncRelationships({ tables, relationships: [] })
    const plan = buildDiagramDdl(base, next)
    expect(plan.statements).toContain('BEGIN;')
    expect(plan.statements.some((statement) => statement.includes('CREATE TABLE "tags"'))).toBe(true)
    expect(plan.statements.some((statement) => statement.includes('FOREIGN KEY ("id") REFERENCES "users" ("id") ON DELETE SET NULL'))).toBe(true)
    expect(plan.statements).toContain('CREATE UNIQUE INDEX "idx_tags_id" ON "tags" ("id");')
    expect(plan.summary.createdTables).toBe(1)
  })

  it('requires manual handling before dropping a table with dependent views', () => {
    const base = schema({
      views: [{ name: 'order_view', sql: 'CREATE VIEW order_view AS SELECT * FROM orders', table: 'orders' }],
    })
    const draft = draftOf(base)
    const next = syncRelationships({ tables: draft.tables.filter((table) => table.id !== 'orders'), relationships: [] })
    const plan = buildDiagramDdl(base, next, { views: base.views })
    expect(plan.status).toBe('manual')
    expect(plan.statements).toEqual([])
    expect(plan.manualReasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'unsupported_dependency', target: 'order_view' }),
    ]))
    expect(plan.warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'data_loss_drop_table', target: 'orders' }),
    ]))
    expect(plan.summary.droppedTables).toBe(1)
  })

  it('rebuilds modified tables through a temporary table', () => {
    const draft = updateTable(draftOf(), 'users', (table) => ({
      ...table,
      columns: table.columns.map((column) => (column.name === 'email' ? { ...column, notNull: false } : column)),
    }))
    const plan = buildDiagramDdl(schema(), draft)
    expect(plan.statements.some((statement) => statement.includes('CREATE TABLE "users__rebuild"'))).toBe(true)
    expect(plan.statements.some((statement) => statement.includes('INSERT INTO "users__rebuild" ("id", "email") SELECT "id", "email" FROM "users";'))).toBe(true)
    expect(plan.statements).toContain('DROP TABLE "users";')
    expect(plan.statements).toContain('ALTER TABLE "users__rebuild" RENAME TO "users";')
    expect(plan.summary.rebuiltTables).toBe(1)
  })

  it('adds and drops indexes without rebuilding the table', () => {
    const added = updateTable(draftOf(), 'tags', (table) => ({
      ...table,
      indexes: [{ id: 'i', name: 'idx_tags_name', unique: false, columns: ['name'], raw: null }],
    }))
    const addPlan = buildDiagramDdl(schema(), added)
    expect(addPlan.statements).toContain('CREATE INDEX "idx_tags_name" ON "tags" ("name");')
    expect(addPlan.statements.some((statement) => statement.includes('__rebuild'))).toBe(false)
    expect(addPlan.summary.createdIndexes).toBe(1)

    const removed = updateTable(draftOf(), 'orders', (table) => ({ ...table, indexes: [] }))
    const dropPlan = buildDiagramDdl(schema(), removed)
    expect(dropPlan.statements).toContain('DROP INDEX "idx_orders_code";')
    expect(dropPlan.summary.droppedIndexes).toBe(1)
  })

  it('renames a table without rebuilding it', () => {
    const draft = renameTableInDraft(draftOf(), 'users', 'accounts')
    const plan = buildDiagramDdl(schema(), draft)
    expect(plan.statements).toContain('ALTER TABLE "users" RENAME TO "accounts";')
    expect(plan.statements.some((statement) => statement.includes('__rebuild'))).toBe(false)
    expect(plan.statements.some((statement) => statement.includes('CREATE TABLE'))).toBe(false)
  })

  it('rebuilds a renamed table with structure changes and copies from the old name', () => {
    const renamed = renameTableInDraft(draftOf(), 'users', 'accounts')
    const draft = updateTable(renamed, 'accounts', (table) => ({
      ...table,
      columns: table.columns.map((column) => (column.name === 'email' ? { ...column, notNull: false } : column)),
    }))
    const plan = buildDiagramDdl(schema(), draft)
    expect(plan.statements.some((statement) => statement.includes('CREATE TABLE "accounts__rebuild"'))).toBe(true)
    expect(plan.statements).toContain('ALTER TABLE "users" RENAME TO "accounts";')
    expect(plan.statements.some((statement) => statement.includes('FROM "accounts";'))).toBe(true)
    expect(plan.statements).toContain('ALTER TABLE "accounts__rebuild" RENAME TO "accounts";')
  })

  it('drops columns with a data loss warning and skips constraints that reference them', () => {
    const draft = updateTable(draftOf(), 'orders', (table) => ({
      ...table,
      columns: table.columns.filter((column) => column.name !== 'user_id'),
    }))
    const plan = buildDiagramDdl(schema(), draft)
    expect(plan.warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'data_loss_drop_column', target: 'orders.user_id' }),
      expect.objectContaining({ code: 'constraint_references_removed_column' }),
    ]))
    expect(plan.statements.some((statement) => statement.includes('FOREIGN KEY ("user_id")'))).toBe(false)
    expect(plan.statements.some((statement) => statement.includes('"user_id" INTEGER'))).toBe(false)
  })

  it('uses native column rename instead of rebuilding the table', () => {
    const draft = updateTable(draftOf(), 'users', (table) => ({
      ...table,
      columns: table.columns.map((column) => (column.name === 'email' ? { ...column, name: 'mail' } : column)),
    }))
    const plan = buildDiagramDdl(schema(), draft)
    expect(plan.statements).toContain('ALTER TABLE "users" RENAME COLUMN "email" TO "mail";')
    expect(plan.statements.some((statement) => statement.includes('__rebuild'))).toBe(false)
  })

  it('requires manual handling for constraints that cannot be expressed safely', () => {
    const unknown: DiagramConstraint = { id: 'unknown', kind: 'unknown', raw: 'EXCLUDE USING gist (room WITH =)' }
    const draft = updateTable(draftOf(), 'tags', (table) => ({
      ...table,
      columns: table.columns.map((column) => (column.name === 'name' ? { ...column, notNull: true } : column)),
      constraints: [...table.constraints, unknown],
    }))
    const plan = buildDiagramDdl(schema(), draft)
    expect(plan.status).toBe('manual')
    expect(plan.statements).toEqual([])
    expect(plan.manualReasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'unsupported_definition' }),
    ]))
  })

  it('warns when a foreign key target is not a key or the types do not match', () => {
    const draft = draftOf()
    const users = findTable(draft, 'users')!
    const tables = draft.tables.map((table) => (
      table.id === 'tags'
        ? {
            ...table,
            columns: table.columns.map((column) => (column.name === 'name' ? { ...column, type: 'INTEGER' } : column)),
            constraints: [{
              id: 'bad-fk',
              kind: 'foreign-key' as const,
              raw: '',
              columns: ['name'],
              refTable: 'users',
              refColumns: ['email'],
            }],
          }
        : table
    ))
    const next = syncRelationships({ tables, relationships: [] })
    expect(users).toBeTruthy()
    const plan = buildDiagramDdl(schema(), next)
    expect(plan.warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'fk_target_not_key' }),
      expect.objectContaining({ code: 'fk_type_mismatch' }),
    ]))
  })

  it('reports foreign key cycles', () => {
    const draft = draftOf()
    const tables = draft.tables.map((table) => {
      if (table.id === 'users') {
        return {
          ...table,
          constraints: [...table.constraints, {
            id: 'cycle-fk',
            kind: 'foreign-key' as const,
            raw: '',
            columns: ['id'],
            refTable: 'orders',
            refColumns: ['id'],
          }],
        }
      }
      return table
    })
    const plan = buildDiagramDdl(schema(), syncRelationships({ tables, relationships: [] }))
    expect(plan.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'fk_cycle' })]))
  })

  it('creates tables without a primary key with a warning', () => {
    const draft = draftOf()
    const tables = draft.tables.map((table) => (
      table.id === 'tags'
        ? { ...table, columns: table.columns.map((column) => ({ ...column, pk: false })) }
        : table
    ))
    const plan = buildDiagramDdl(schema(), syncRelationships({ tables, relationships: [] }))
    expect(plan.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'no_primary_key', target: 'tags' })]))
  })

  it('recreates dependent views and triggers when a table is rebuilt', () => {
    const base = schema({
      views: [{ name: 'user_view', sql: 'CREATE VIEW user_view AS SELECT id FROM users', table: 'users' }],
      triggers: [{ name: 'user_trigger', sql: 'CREATE TRIGGER user_trigger AFTER INSERT ON users BEGIN SELECT 1; END', table: 'users' }],
    })
    const draft = updateTable(draftOf(base), 'users', (table) => ({
      ...table,
      columns: table.columns.map((column) => (column.name === 'email' ? { ...column, notNull: false } : column)),
    }))
    const plan = buildDiagramDdl(base, draft, { views: base.views, triggers: base.triggers })
    expect(plan.statements).toContain('DROP VIEW "user_view";')
    expect(plan.statements.some((statement) => statement.includes('CREATE VIEW user_view'))).toBe(true)
    expect(plan.statements.some((statement) => statement.includes('CREATE TRIGGER user_trigger'))).toBe(true)
  })

  it('rebuilds relationships from table constraints after edits', () => {
    const draft = draftOf()
    const tags = findTable(draft, 'tags')!
    expect(buildRelationships(draft.tables).length).toBe(1)
    expect(tags.constraints).toHaveLength(0)
  })

  it('edits expression and partial indexes as one validated raw SQL statement', () => {
    const base = schema({
      indexes: [{
        name: 'idx_orders_code',
        unique: false,
        columns: [],
        origin: 'c',
        table: 'orders',
        sql: 'CREATE INDEX idx_orders_code ON orders (lower(code) COLLATE NOCASE DESC) WHERE code IS NOT NULL',
      }],
    })
    const draft = updateTable(draftOf(base), 'orders', (table) => ({
      ...table,
      indexes: table.indexes.map((index) => ({
        ...index,
        unique: true,
        raw: 'CREATE UNIQUE INDEX idx_orders_code ON orders (lower(code) COLLATE BINARY DESC) WHERE code IS NOT NULL',
      })),
    }))
    const plan = buildDiagramDdl(base, draft)
    expect(plan.status).toBe('ready')
    expect(plan.statements).toContain('DROP INDEX "idx_orders_code";')
    expect(plan.statements).toContain(
      'CREATE UNIQUE INDEX idx_orders_code ON orders (lower(code) COLLATE BINARY DESC) WHERE code IS NOT NULL;',
    )
    expect(plan.statements.some((statement) => statement.includes('__rebuild'))).toBe(false)
  })

  it.each([
    'CREATE INDEX idx_bad ON tags (name); DROP TABLE users;',
    'CREATE INDEX idx_bad ON users (email)',
    'CREATE INDEX other_name ON tags (name)',
  ])('requires manual handling for unsafe raw index SQL: %s', (sql) => {
    const draft = updateTable(draftOf(), 'tags', (table) => ({
      ...table,
      indexes: [{ id: 'bad', name: 'idx_bad', unique: false, columns: ['name'], raw: sql }],
    }))
    const plan = buildDiagramDdl(schema(), draft)
    expect(plan.status).toBe('manual')
    expect(plan.statements).toEqual([])
    expect(plan.manualReasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'unsupported_definition', target: 'tags.idx_bad' }),
    ]))
  })

  it('preserves generated columns and strict table options through an unrelated rebuild', () => {
    const original = table(`CREATE TABLE metrics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      amount INTEGER NOT NULL,
      doubled INTEGER GENERATED ALWAYS AS (amount * 2) STORED,
      label TEXT COLLATE NOCASE CHECK (label <> '')
    ) STRICT`)
    const base = schema({ tables: [original] })
    const draft = updateTable(draftOf(base), 'metrics', (table) => ({
      ...table,
      columns: [...table.columns, {
        id: 'new-note', name: 'note', type: 'TEXT', notNull: false, pk: false, pkPosition: 0,
        default: null, unique: false, check: null, collate: null, generated: null, autoIncrement: false,
      }],
    }))
    const plan = buildDiagramDdl(base, draft)
    expect(plan.status).toBe('ready')
    const create = plan.statements.find((statement) => statement.includes('metrics__rebuild'))
    expect(create).toContain('AUTOINCREMENT')
    expect(create).toContain('GENERATED ALWAYS AS (amount * 2) STORED')
    expect(create).toContain('COLLATE NOCASE')
    expect(create).toContain('STRICT')
    expect(plan.statements.some((statement) => /INSERT INTO .*doubled/.test(statement))).toBe(false)
  })

  it('preserves WITHOUT ROWID when rebuilding a table', () => {
    const original = table('CREATE TABLE memberships (user_id INTEGER, tenant_id INTEGER, PRIMARY KEY (user_id, tenant_id)) WITHOUT ROWID')
    const base = schema({ tables: [original] })
    const draft = updateTable(draftOf(base), 'memberships', (table) => ({
      ...table,
      columns: table.columns.map((column) => column.name === 'tenant_id' ? { ...column, notNull: true } : column),
    }))
    const plan = buildDiagramDdl(base, draft)
    expect(plan.status).toBe('ready')
    expect(plan.statements.find((statement) => statement.includes('memberships__rebuild'))).toContain('WITHOUT ROWID')
  })

  it.each(['add', 'remove'])('requires manual handling when changing a column to or from generated: %s', (direction) => {
    const original = table(direction === 'remove'
      ? 'CREATE TABLE metrics (id INTEGER PRIMARY KEY, amount INTEGER, doubled INTEGER GENERATED ALWAYS AS (amount * 2) STORED)'
      : 'CREATE TABLE metrics (id INTEGER PRIMARY KEY, amount INTEGER, doubled INTEGER)')
    const base = schema({ tables: [original] })
    const draft = updateTable(draftOf(base), 'metrics', (table) => ({
      ...table,
      columns: table.columns.map((column) => column.name === 'doubled'
        ? { ...column, generated: direction === 'add' ? '(amount * 2) STORED' : null }
        : column),
    }))
    const plan = buildDiagramDdl(base, draft)
    expect(plan.status).toBe('manual')
    expect(plan.statements).toEqual([])
    expect(plan.manualReasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'unsupported_definition', target: 'metrics.doubled' }),
    ]))
  })

  it('rejects generated primary keys and invalid AUTOINCREMENT placements before execution', () => {
    const base = schema({ tables: [table('CREATE TABLE metrics (id INTEGER PRIMARY KEY, amount INTEGER)')] })
    const generatedKey = updateTable(draftOf(base), 'metrics', (table) => ({
      ...table,
      columns: table.columns.map((column) => column.name === 'amount'
        ? { ...column, pk: true, pkPosition: 2, generated: '(id + 1)' }
        : column),
    }))
    expect(buildDiagramDdl(base, generatedKey).status).toBe('manual')

    const invalidAutoIncrement = updateTable(draftOf(base), 'metrics', (table) => ({
      ...table,
      columns: table.columns.map((column) => column.name === 'amount'
        ? { ...column, pk: true, pkPosition: 2, autoIncrement: true }
        : column),
    }))
    const plan = buildDiagramDdl(base, invalidAutoIncrement)
    expect(plan.status).toBe('manual')
    expect(plan.statements).toEqual([])
  })
})

describe('buildDefinitionDdl', () => {
  it('previews view and trigger creation, replacement and deletion', () => {
    const base = schema({
      views: [{ name: 'user_view', sql: 'CREATE VIEW user_view AS SELECT id FROM users' }],
      triggers: [{ name: 'user_trigger', sql: 'CREATE TRIGGER user_trigger AFTER INSERT ON users BEGIN SELECT 1; END', table: 'users' }],
    })
    const create = buildDefinitionDdl(base, {
      kind: 'view', name: 'active_users', sql: 'CREATE VIEW active_users AS SELECT id FROM users WHERE id > 0',
    })
    expect(create.status).toBe('ready')
    expect(create.statements).toEqual(['BEGIN;', 'CREATE VIEW active_users AS SELECT id FROM users WHERE id > 0;', 'COMMIT;'])

    const replace = buildDefinitionDdl(base, {
      kind: 'trigger', previousName: 'user_trigger', name: 'user_trigger',
      sql: 'CREATE TRIGGER user_trigger BEFORE INSERT ON users BEGIN SELECT 2; END',
    })
    expect(replace.statements).toEqual([
      'BEGIN;', 'DROP TRIGGER "user_trigger";',
      'CREATE TRIGGER user_trigger BEFORE INSERT ON users BEGIN SELECT 2; END;', 'COMMIT;',
    ])

    const remove = buildDefinitionDdl(base, { kind: 'view', previousName: 'user_view' })
    expect(remove.statements).toEqual(['BEGIN;', 'DROP VIEW "user_view";', 'COMMIT;'])
  })

  it.each([
    { kind: 'view' as const, name: 'bad', sql: 'CREATE VIEW bad AS SELECT 1; DROP TABLE users;' },
    { kind: 'trigger' as const, name: 'bad', sql: 'CREATE TABLE bad (id INTEGER)' },
    { kind: 'view' as const, name: 'user_view', sql: 'CREATE VIEW user_view AS SELECT 1' },
  ])('requires manual handling for invalid or conflicting definitions: %j', (input) => {
    const base = schema({ views: [{ name: 'user_view', sql: 'CREATE VIEW user_view AS SELECT id FROM users' }] })
    const plan = buildDefinitionDdl(base, input)
    expect(plan.status).toBe('manual')
    expect(plan.statements).toEqual([])
    expect(plan.manualReasons).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'unsupported_definition' }),
    ]))
  })

  it('requires manual handling when a deleted or replaced view has dependents', () => {
    const base = schema({
      views: [
        { name: 'user_view', sql: 'CREATE VIEW user_view AS SELECT id FROM users' },
        { name: 'user_ids', sql: 'CREATE VIEW user_ids AS SELECT id FROM user_view' },
      ],
      triggers: [{
        name: 'user_view_insert',
        sql: 'CREATE TRIGGER user_view_insert INSTEAD OF INSERT ON user_view BEGIN SELECT 1; END',
        table: 'user_view',
      }],
    })
    for (const input of [
      { kind: 'view' as const, previousName: 'user_view' },
      { kind: 'view' as const, previousName: 'user_view', name: 'user_view', sql: 'CREATE VIEW user_view AS SELECT email FROM users' },
    ]) {
      const plan = buildDefinitionDdl(base, input)
      expect(plan.status).toBe('manual')
      expect(plan.statements).toEqual([])
      expect(plan.manualReasons).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'unsupported_dependency', target: 'user_ids' }),
        expect.objectContaining({ code: 'unsupported_dependency', target: 'user_view_insert' }),
      ]))
    }
  })
})