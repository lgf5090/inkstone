/** Migration application, column repair and final schema assertions. */
import type { DatabaseState } from '../env'
import { getMeta } from './metadata'
import { DATABASE_STATE_KEY, FTS_STATEMENT, REQUIRED_COLUMNS, REQUIRED_INDEXES, REQUIRED_TABLES, SCHEMA_MIGRATIONS, SCHEMA_STATEMENTS, TABLE_SCHEMA_STATEMENTS, hasColumn } from './schema-statements'
export async function applyMigrations(db: D1Database): Promise<void> {
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       version INTEGER PRIMARY KEY,
       applied_at INTEGER NOT NULL
     )`,
  ).run()
  const { results } = await db.prepare(`SELECT version FROM schema_migrations`).all<{ version: number }>()
  const applied = new Set(results.map((row) => row.version))
  assertUniqueSchemaMigrations()

  for (const migration of SCHEMA_MIGRATIONS) {
    // A database whose ledger says a version ran, but which does not have the shape that version
    // adds, was written by something else: another branch that spent the same numbers on other
    // work, or a restore from before it. The shape is the fact and the number is only a note about
    // it, so the note is corrected afterwards by `repairMissingColumns` rather than trusted here.
    if (applied.has(migration.version)) continue
    let migrationStatements = migration.statements
    // Either guard means the shape this version exists to produce is already the shape of the database:
    // an `ADD` whose column is here, or a `DROP` whose column is not. The statements are skipped and the
    // number is written all the same, which is what keeps a version from being asked twice per boot.
    if (migration.skipIfColumnExists && await hasColumn(db, migration.skipIfColumnExists)) {
      migrationStatements = []
    }
    if (migration.skipIfColumnMissing && !await hasColumn(db, migration.skipIfColumnMissing)) {
      migrationStatements = []
    }
    const statements = migrationStatements.map((statement) => db.prepare(statement))
    statements.push(
      db.prepare(`INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?1, ?2)`)
        .bind(migration.version, Date.now()),
    )
    await db.batch(statements)
  }
  await repairMissingColumns(db, applied)
}

/** Whether a table already carries the column a migration guards itself on. */

/**
 * Add the required columns that the ledger claims already arrived.
 *
 * Only two kinds of statement can be replayed safely: `CREATE ... IF NOT EXISTS`, and
 * `ALTER TABLE ... ADD COLUMN`, which is what every column this schema has ever gained came in
 * through. Anything else is left alone — replaying an `UPDATE` or an `INSERT` would repeat work the
 * database has already counted. A column no migration adds stays a gap, and the boot then refuses
 * the schema out loud rather than serving a half-built database.
 */
export async function repairMissingColumns(db: D1Database, applied: Set<number>): Promise<void> {
  const gaps = await missingColumns(db)
  if (!gaps.size) return
  const replayable = replayableAdditions(applied)
  let repaired = 0
  for (const [table, missing] of [...gaps]) {
    for (const column of missing) {
      const definition = replayable.get(`${table}.${column}`) ?? declaredColumn(table, column)
      if (!definition) continue
      // Each gap is one column and is visited once, so nothing here can add the same column twice:
      // a failure is a real schema problem and belongs in the face of whoever deployed.
      await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${definition}`).run()
      repaired++
    }
  }
  if (repaired) {
    console.warn(`[inkstone] Schema repair: added ${repaired} column(s) the migration ledger claimed were there`)
  }
}

/**
 * The `ADD COLUMN` statements this schema's own migrations used, keyed by `table.column`.
 *
 * A column that arrived later carries the default its migration chose, which is not always what the
 * `CREATE TABLE` says — so the migration wins when there is one, and the table definition is the
 * fallback for columns a branch never numbered at all.
 */
export function replayableAdditions(applied: Set<number>): Map<string, string> {
  const out = new Map<string, string>()
  for (const migration of SCHEMA_MIGRATIONS) {
    if (!applied.has(migration.version)) continue
    for (const statement of migration.statements) {
      const added = /^ALTER\s+TABLE\s+(\w+)\s+ADD\s+COLUMN\s+(\w+)\s+(.*)$/is.exec(statement.trim())
      if (!added) continue
      const key = `${added[1]}.${added[2]}`
      if (!out.has(key)) out.set(key, `${added[2]} ${added[3]}`.trim())
    }
  }
  return out
}

/** The column as the `CREATE TABLE` for it declares it, or nothing a safe `ADD COLUMN` can build. */
export function declaredColumn(table: string, column: string): string | null {
  const statement = TABLE_SCHEMA_STATEMENTS.find((text) => text.includes(`IF NOT EXISTS ${table} (`))
  if (!statement) return null
  const body = statement.slice(statement.indexOf('(', statement.indexOf(table)) + 1, statement.lastIndexOf(')'))
  for (const line of body.split('\n')) {
    const trimmed = line.trim().replace(/,$/, '')
    const declared = new RegExp(`^${column}\\s+(.*)$`, 'i').exec(trimmed)
    if (!declared) continue
    const definition = declared[1]!.trim()
    // A primary or unique key cannot be added to a table that already has rows.
    if (/\b(PRIMARY|UNIQUE)\b/i.test(definition)) return null
    return definition ? `${column} ${definition}` : `${column}`
  }
  return null
}

export async function readStoredDatabaseState(db: D1Database): Promise<DatabaseState | null> {
  try {
    const raw = await getMeta(db, DATABASE_STATE_KEY)
    if (!raw) return null
    const value = JSON.parse(raw) as { schema?: unknown; ftsEnabled?: unknown }
    if (value.schema !== schemaFingerprint() || typeof value.ftsEnabled !== 'boolean') return null
    return { ftsEnabled: value.ftsEnabled }
  } catch {
    return null
  }
}

export function schemaFingerprint(): string {
  const migrationSource = SCHEMA_MIGRATIONS.map((migration) => JSON.stringify({
    version: migration.version,
    statements: migration.statements,
    skipIfColumnExists: migration.skipIfColumnExists ?? null,
  }))
  const source = [...SCHEMA_STATEMENTS, FTS_STATEMENT, ...migrationSource].join('\n')
  let hash = 0x811c9dc5
  for (let index = 0; index < source.length; index++) {
    hash = Math.imul(hash ^ source.charCodeAt(index), 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/** The required columns that an existing table does not have, by table. */
export async function missingColumns(db: D1Database): Promise<Map<string, Set<string>>> {
  const tableEntries = Object.entries(REQUIRED_COLUMNS)
  const pragmaStatements = tableEntries.map(([table]) => db.prepare(`PRAGMA table_info(${table})`))
  const batchResults = await db.batch<{ name: string }>(pragmaStatements)
  const gaps = new Map<string, Set<string>>()
  for (let index = 0; index < tableEntries.length; index++) {
    const [table, required] = tableEntries[index]!
    const columns = new Set((batchResults[index]!.results ?? []).map((row) => row.name))
    if (!columns.size) continue
    const missing = required.filter((column) => !columns.has(column))
    if (missing.length) gaps.set(table, new Set(missing))
  }
  return gaps
}

export async function assertFinalSchema(db: D1Database): Promise<void> {
  const { results: tableRows } = await db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
    .all<{ name: string }>()
  const tables = new Set(tableRows.map((row) => row.name))
  const missingTables = REQUIRED_TABLES.filter((table) => !tables.has(table))
  if (missingTables.length) {
    throw new Error(
      `The database migration did not produce the required tables: ${missingTables.join(', ')}`,
    )
  }

  const { results: indexRows } = await db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'index'`)
    .all<{ name: string }>()
  const indexes = new Set(indexRows.map((row) => row.name))
  const missingIndexes = REQUIRED_INDEXES.filter((index) => !indexes.has(index))
  if (missingIndexes.length) {
    throw new Error(
      `The database migration did not produce the required indexes: ${missingIndexes.join(', ')}`,
    )
  }

  const gaps = await missingColumns(db)
  if (gaps.size) {
    const first = gaps.entries().next().value as [string, Set<string>]
    throw new Error(
      `The database schema is incompatible (${first[0]} is missing ${[...first[1]].join(', ')})`,
    )
  }
}

export function assertUniqueSchemaMigrations(
  migrations: readonly { version: number }[] = SCHEMA_MIGRATIONS,
): void {
  const declared = new Set<number>()
  for (const migration of migrations) {
    if (declared.has(migration.version)) throw new Error(`Duplicate schema migration version ${migration.version}`)
    declared.add(migration.version)
  }
}
