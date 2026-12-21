/** Legacy schema repair and FTS identifier upgrade helpers. */
import { READER_BOOK_INDEX, READER_BOOK_TABLE } from './reader-schema'
import { FTS_STATEMENT } from './schema-statements'
export async function dropMemosSearchCopyColumn(db: D1Database): Promise<void> {
  const { results } = await db.prepare('PRAGMA table_info(memos_items)').all<{ name: string }>()
  if (results.some((column) => column.name === 'content_search')) {
    await db.prepare('ALTER TABLE memos_items DROP COLUMN content_search').run()
  }
}

export async function upgradeFtsIdentifiers(db: D1Database): Promise<void> {
  await rebuildFtsIfLegacyShape(db, /note_id\s+UNINDEXED/i, 'notes_fts_identifiers')
  await rebuildFtsIfLegacyShape(db, /user_id\s+UNINDEXED/i, 'notes_fts_tenant')
}

export async function rebuildFtsIfLegacyShape(
  db: D1Database,
  legacyPattern: RegExp,
  tempName: string,
): Promise<void> {
  const table = await db.prepare(
    `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notes_fts'`,
  ).first<{ sql: string }>()
  if (!table || !legacyPattern.test(table.sql)) return
  // Keep the existing indexed text and rowids. The batch either replaces the
  // complete index or rolls back, including when an old installation retries.
  await db.batch([
    db.prepare(FTS_STATEMENT.replace('notes_fts', tempName)),
    db.prepare(`INSERT INTO ${tempName} (rowid, note_id, user_id, title, body)
      SELECT rowid, note_id, user_id, title, body FROM notes_fts`),
    db.prepare(`DROP TABLE notes_fts`),
    db.prepare(`ALTER TABLE ${tempName} RENAME TO notes_fts`),
  ])
}

/**
 * Put the reader's shelf rows under their own account's key.
 *
 * `reader_books` used to make the book id the whole primary key, while the id itself is minted by the
 * client from the file's name and size — so two accounts that added the same file held the same key and
 * a push from one replaced the other's row away. SQLite cannot alter a primary key, so the table is
 * rebuilt in place the way the full-text index is: copy, drop, rename, in one batch that either lands
 * whole or leaves the old table alone. Only the legacy shape is rebuilt, so a converged database pays
 * one read of `sqlite_master` and nothing else.
 */
export async function repairReaderBookTenantKey(db: D1Database): Promise<void> {
  const table = await db.prepare(
    `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'reader_books'`,
  ).first<{ sql: string }>()
  if (!table || !/\bid\s+TEXT\s+PRIMARY\s+KEY\b/i.test(table.sql)) return
  // The columns are named on both sides of the copy on purpose: a database whose ledger lied about a
  // reader column would then fail the insert loudly instead of shifting every value one slot right.
  const columns = 'id, user_id, title, author, format, filename, language, publisher, size, unit_count, r2_key, has_cover, toc, added_at, updated_at, has_blob, cover_key, cover_size'
  await db.batch([
    db.prepare(READER_BOOK_TABLE.replace('IF NOT EXISTS reader_books', 'reader_books_tenant_key')),
    db.prepare(`INSERT INTO reader_books_tenant_key (${columns}) SELECT ${columns} FROM reader_books`),
    db.prepare('DROP TABLE reader_books'),
    db.prepare('ALTER TABLE reader_books_tenant_key RENAME TO reader_books'),
    // Dropping the table dropped its index with it; the shelf is read one account at a time, so it
    // has to be back before the boot checks the required indexes.
    db.prepare(READER_BOOK_INDEX),
  ])
  console.warn('[inkstone] Schema repair: rebuilt reader_books on a per-account primary key')
}

/**
 * Moves an older database's tasks into the table the to-do app owns.
 *
 * The task list began as `chat_tasks` inside the assistant schema. Renaming it is not a migration:
 * a migration would have to be written against a table name that either exists or does not, and the
 * ledger cannot express "only when the old table is still here". A repair step can — and, more
 * importantly, it can refuse to drop anything until every row has landed in the new table. A copy
 * that silently lost a row would be worse than a boot that stops and says so.
 */
export async function migrateTaskTable(db: D1Database): Promise<void> {
  const legacy = await db
    .prepare(`SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'chat_tasks'`)
    .first<{ present: number }>()
  if (!legacy) return
  const columns = 'user_id, id, title, description, status, priority, due_at, project_id, created_at, updated_at, completed_at'
  const before = await db.prepare(`SELECT COUNT(*) AS n FROM chat_tasks`).first<{ n: number }>()
  await db
    .prepare(`INSERT OR IGNORE INTO todos_tasks (${columns}) SELECT ${columns} FROM chat_tasks`)
    .run()
  const after = await db.prepare(`SELECT COUNT(*) AS n FROM todos_tasks`).first<{ n: number }>()
  const copied = after?.n ?? 0
  const original = before?.n ?? 0
  if (copied < original) {
    throw new Error(
      `The task table could not be moved: ${copied} of ${original} rows reached todos_tasks. ` +
      'chat_tasks has been left untouched, so no task was lost; the boot stops here rather than dropping it.',
    )
  }
  await db.prepare(`DROP TABLE chat_tasks`).run()
  console.warn('[inkstone] Schema repair: moved chat_tasks into todos_tasks')
}
