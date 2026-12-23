import { describe, expect, it } from 'vitest'
import { parseCreateTable, parseCreateTableDefinitions } from './schema-parse'
import { diffSchemas, objectDiffEntries, objectDiffStatements, schemaStatements, type ShapeColumn, type TableShape } from './schema-diff'

function tableShape(sql: string): TableShape {
  const parsed = parseCreateTable(sql)
  if (!parsed) throw new Error(`Could not parse fixture: ${sql}`)
  const definitions = parseCreateTableDefinitions(sql)?.columns
  return {
    name: parsed.name,
    sql: parsed.sql,
    constraints: parsed.tableConstraints,
    withoutRowid: parsed.withoutRowid,
    strict: parsed.strict,
    columns: parsed.columns.map((column) => ({
      ...column,
      definition: definitions?.get(column.name.toLowerCase()),
    })),
  }
}

function addedColumnDiff(sql: string) {
  const source = tableShape(sql)
  const target = tableShape('CREATE TABLE items (id INTEGER PRIMARY KEY)')
  const diff = diffSchemas([source], [target])[0]
  if (!diff) throw new Error('Expected a table diff')
  return { statements: schemaStatements([diff], [source]), manualColumns: diff.manualColumns }
}

describe('schema diff added columns', () => {
  it('preserves supported defaults, checks, collations, references and generated expressions', () => {
    const result = addedColumnDiff(`
      CREATE TABLE items (
        id INTEGER PRIMARY KEY,
        code TEXT NOT NULL DEFAULT 'pending' CHECK (length(code) > 0) COLLATE NOCASE,
        parent_id INTEGER REFERENCES parent(id) ON DELETE CASCADE,
        doubled INTEGER GENERATED ALWAYS AS (id * 2) VIRTUAL
      )
    `)

    expect(result.manualColumns).toEqual([])
    expect(result.statements).toEqual([
      'ALTER TABLE "items" ADD COLUMN code TEXT NOT NULL DEFAULT \'pending\' CHECK (length(code) > 0) COLLATE NOCASE;',
      'ALTER TABLE "items" ADD COLUMN parent_id INTEGER REFERENCES parent(id) ON DELETE CASCADE;',
      'ALTER TABLE "items" ADD COLUMN doubled INTEGER GENERATED ALWAYS AS (id * 2) VIRTUAL;',
    ])
  })

  it.each([
    ['UNIQUE', 'code TEXT UNIQUE'],
    ['PRIMARY KEY', 'code INTEGER PRIMARY KEY'],
    ['NOT NULL without a default', 'code TEXT NOT NULL'],
    ['a non-constant default', "code TEXT DEFAULT (lower('X'))"],
    ['a time-dependent default', 'code TEXT DEFAULT CURRENT_TIMESTAMP'],
    ['a foreign key with a non-NULL default', "code TEXT REFERENCES parent(id) DEFAULT 'p'"],
    ['a stored generated column', 'code TEXT GENERATED ALWAYS AS (id) STORED'],
  ])('marks %s as manual instead of emitting ADD COLUMN', (_label, definition) => {
    const result = addedColumnDiff(`CREATE TABLE items (id INTEGER PRIMARY KEY, ${definition})`)

    expect(result.manualColumns).toEqual([expect.objectContaining({ name: 'code', definition })])
    expect(result.statements).toEqual([])
  })

  it('detects changed defaults, unique, references, checks, collation, generated and table constraints', () => {
    const source = tableShape(`
      CREATE TABLE items (
        id INTEGER PRIMARY KEY,
        code TEXT NOT NULL DEFAULT 'new' UNIQUE CHECK (length(code) > 0) COLLATE NOCASE,
        parent_id INTEGER REFERENCES parent(id) ON DELETE CASCADE,
        doubled INTEGER GENERATED ALWAYS AS (id * 2) VIRTUAL,
        UNIQUE (code, parent_id)
      ) STRICT
    `)
    const target = tableShape(`
      CREATE TABLE items (
        id INTEGER PRIMARY KEY,
        code TEXT DEFAULT 'old',
        parent_id INTEGER REFERENCES parent(id) ON DELETE SET NULL,
        doubled INTEGER,
        UNIQUE (code)
      )
    `)

    const diff = diffSchemas([source], [target])[0]!
    expect(diff.constraintChanges).toEqual(expect.arrayContaining([
      expect.objectContaining({ column: 'code', to: "DEFAULT 'new'" }),
      expect.objectContaining({ column: 'code', to: 'UNIQUE' }),
      expect.objectContaining({ column: 'code', to: 'CHECK (length(code) > 0)' }),
      expect.objectContaining({ column: 'code', to: 'COLLATE NOCASE' }),
      expect.objectContaining({ column: 'parent_id', to: expect.stringContaining('ON DELETE CASCADE') }),
      expect.objectContaining({ column: 'doubled', to: expect.stringContaining('GENERATED') }),
      expect.objectContaining({ column: '(table)', to: expect.stringContaining('STRICT') }),
    ]))
  })

  it('renders a complete fallback definition when raw SQL is unavailable', () => {
    const column: ShapeColumn = {
      name: 'parent_id',
      type: 'INTEGER',
      notNull: false,
      pk: false,
      references: { table: 'parent', column: 'id', onUpdate: 'CASCADE', onDelete: 'SET NULL' },
    }
    const source: TableShape = {
      name: 'items',
      sql: '',
      columns: [
        { name: 'id', type: 'INTEGER', notNull: false, pk: true },
        column,
      ],
    }
    const target: TableShape = { name: 'items', sql: '', columns: [source.columns[0]!] }
    const diff = diffSchemas([source], [target])[0]!

    expect(schemaStatements([diff], [source])).toEqual([
      'ALTER TABLE "items" ADD COLUMN "parent_id" INTEGER REFERENCES "parent" ("id") ON UPDATE CASCADE ON DELETE SET NULL;',
    ])
  })

  it('ignores whitespace differences when comparing views, triggers and indexes', () => {
    const source = {
      views: [{ name: 'v', sql: 'CREATE VIEW v AS SELECT 1' }],
      triggers: [{ name: 't', sql: 'CREATE TRIGGER t AFTER INSERT ON items BEGIN SELECT 1; END' }],
      indexes: [{ name: 'idx', sql: 'CREATE INDEX idx ON items(id)' }],
    }
    const target = {
      views: [{ name: 'v', sql: 'CREATE   VIEW   v\nAS SELECT 1;' }],
      triggers: [{ name: 't', sql: 'CREATE TRIGGER t AFTER INSERT ON items BEGIN SELECT 1; END' }],
      indexes: [{ name: 'idx', sql: 'CREATE UNIQUE INDEX idx ON items(id)' }],
    }
    expect(objectDiffEntries(source, target)).toEqual([{ kind: 'INDEX', name: 'idx', change: 'changed' }])
    expect(objectDiffStatements(source, target)).toEqual([
      'DROP INDEX IF EXISTS "idx";',
      'CREATE INDEX idx ON items(id);',
    ])
  })
})
