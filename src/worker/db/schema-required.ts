/** Required schema catalog and database initialization helpers. */
import type { DatabaseState, Env } from '../env'
import { setMeta } from './metadata'
import { backfillNoteProperties } from './note-properties'
import { backfillNoteTaskReminders } from './note-task-reminders'
import { applyMigrations, assertFinalSchema, readStoredDatabaseState, schemaFingerprint } from './schema-migrations'
import { dropMemosSearchCopyColumn, migrateTaskTable, repairReaderBookTenantKey, upgradeFtsIdentifiers } from './schema-repairs'
import { CALENDAR_SEARCH_SCHEMA_STATEMENTS, DATABASE_STATE_KEY, FTS_STATEMENT, INDEX_SCHEMA_STATEMENTS, SCHEMA_BATCH_STATEMENTS, SCHEMA_STATEMENTS, TABLE_SCHEMA_STATEMENTS, chunkStatements } from './schema-statements'
import { migrateTaskEvents, migrateTaskReminders, migrateTodoDayColumns } from './schema-todo'

export const initializationCache = new WeakMap<D1Database, Promise<DatabaseState>>()

/**
 * D1 refuses a batch of more than about a hundred statements, and the schema list is now well past
 * that with the assistant's tables. Local doubles accept any size, so the ceiling only shows up on a
 * real deployment — which is why the chunking lives here rather than at each call site, and why the
 * `schema batching` block in `tests/assistant-rules.test.ts` counts the calls instead of trusting the
 * outcome.
 */

export async function runStatements(db: D1Database, statements: readonly string[]): Promise<void> {
  for (const group of chunkStatements(statements, SCHEMA_BATCH_STATEMENTS)) {
    await db.batch(group.map((statement) => db.prepare(statement)))
  }
}

export function initializeDatabase(env: Env): Promise<DatabaseState> {
  const existing = initializationCache.get(env.DB)
  if (existing) return existing

  const pending = createSchema(env.DB).catch((error) => {
    initializationCache.delete(env.DB)
    throw error
  })
  initializationCache.set(env.DB, pending)
  return pending
}

export async function createSchema(db: D1Database): Promise<DatabaseState> {
  const stored = await readStoredDatabaseState(db)
  if (stored) return stored

  const initialized = await db
    .prepare(`SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'users'`)
    .first<{ present: number }>()
  if (!initialized) {
    await runStatements(db, SCHEMA_STATEMENTS)
  } else {
    // Existing installations must converge additively. CREATE IF NOT EXISTS
    // never rewrites user data; running table creation before indexes also
    // lets a partially initialized database recover missing feature tables.
    await runStatements(db, TABLE_SCHEMA_STATEMENTS)
    await runStatements(db, CALENDAR_SEARCH_SCHEMA_STATEMENTS)
  }
  // Ahead of the migrations, and that order is load-bearing: migration 155 drops the two columns this
  // reads, so a boot that ran the migrations first would delete a pending reminder out of the only place
  // an older account had ever written one. Nothing here needs a migration's output — `todos_reminders` is
  // a declared table created by the statements just above, and the pair it empties has been on the task
  // table since before any version number was spent on it.
  await migrateTaskReminders(db)
  await applyMigrations(db)
  await dropMemosSearchCopyColumn(db)
  await backfillNoteProperties(db)
  await backfillNoteTaskReminders(db)
  await repairReaderBookTenantKey(db)
  await migrateTaskTable(db)
  await migrateTodoDayColumns(db)
  // The event backfill asks "does this task have a birth/completion yet" once per task, and without
  // `idx_todos_task_events_task` each answer walks the whole history. On a shelf of ten thousand
  // rows that turns the boot into minutes, so the indexes have to be in place before the probe, not
  // after it. Nothing here is reordered across the tables and migrations it reads: this is still
  // after `applyMigrations`, and the repair functions above never need an index they create.
  if (initialized) {
    await runStatements(db, INDEX_SCHEMA_STATEMENTS)
  }
  await migrateTaskEvents(db)
  await assertFinalSchema(db)

  let state: DatabaseState
  try {
    await db.prepare(FTS_STATEMENT).run()
    await upgradeFtsIdentifiers(db)
    state = { ftsEnabled: true }
  } catch (error) {
    console.warn(
      '[inkstone] Full-text index initialization or upgrade failed; search will use LIKE:',
      error instanceof Error ? error.message : error,
    )
    state = { ftsEnabled: false }
  }
  await setMeta(db, DATABASE_STATE_KEY, JSON.stringify({
    schema: schemaFingerprint(),
    ftsEnabled: state.ftsEnabled,
  }))
  return state
}
