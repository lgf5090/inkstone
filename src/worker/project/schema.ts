/**
 * The project app's tables, in arrays so a fresh database and a migrated one arrive at the same shape
 * by the same text: `SCHEMA_STATEMENTS` spreads these, and migrations 287-291 apply the very same
 * arrays to a database that predates the app.
 *
 * Boards are shared objects, so a board-scoped row keys on its own id and reaches its audience through
 * `project_board_members`; only the account's own furniture (categories, settings) keys on the account.
 * Timestamps are milliseconds and a delete is a stamp, both as the rest of this database does it.
 */

export * from './schema-collaboration'
export * from './schema-core'
export * from './schema-search'
export * from './schema-aux'
export * from './schema-reminders'
export * from './schema-contract'
