/**
 * The to-do app's rows as the scheduled archive can carry them.
 *
 * The section is a dump of `todos_*` rows in the shape the subscription section already uses — one object
 * of arrays keyed by table name, readable in a text editor, restored whole — with one addition the
 * subscription file does not need: the tables it covers are *enumerated from `todos/schema.ts`*. The
 * schema module already declares which tables the app owns, so this module reads that declaration, and a
 * table it has not been told about fails a test rather than quietly missing from every archive the account
 * makes afterwards. That drift is the whole finding this module answers: an app added to the schema and
 * left out of the backup keeps losing data in silence.
 *
 * No name in a statement comes from the file. Table names, column names and the `?n` placeholders are
 * built from this module's own constants; only *values* are read out of the document, and every one of
 * them passes a rule that judges it first, because a backup is external input and the server is the last
 * place that can say so.
 *
 * What the section deliberately does not carry:
 *
 *  - `todos_feeds` and `todos_mail_tokens`. A feed slug is a read grant over the whole task list and a
 *    mail token is a write grant over it, held in the clear so the settings screen can show the address
 *    again. Either one in a file that is emailed and sits in a bucket hands a reader of that file a way
 *    into the account that keeps working after the restore, which is exactly why the subscription section
 *    refuses its inbound token. Both are re-created in Settings, and a restore leaves a live feed or
 *    address alone rather than revoking something the file never described.
 *  - `todos_mail_messages`: the Message-Ids the mail path has already claimed. It is a delivery ledger,
 *    and restoring one neither files a message nor prevents one.
 *  - An interval that was still running when the archive was taken, and a habit stopwatch in the same
 *    state (`todos_counters.running_since`). Both travel as nothing: an open row restored hours or days
 *    later would bill every minute between the snapshot and the restore to that one task or habit, and no
 *    archive can know when the reader stopped it. Restored timers are at rest.
 *  - The bytes of a task's files. `todos_attachments` links a task to a row of the shared `attachments`
 *    table, while the archive's `attachments/` folder holds only the files note bodies mention, so task
 *    files do not travel. The link rows still do, and one is written only when the restoring account
 *    already holds that file — the common case, since the file hub is a different table a todo restore
 *    never touches — and every link the hub could not answer for is counted in the summary.
 *
 * Order matters in both directions and is derived rather than hand-listed: each table names the tables
 * whose ids its rows reference, and the topological order those edges produce is the write order, and
 * reversed, the clear order. A row's parents are therefore complete before the row is placed, which also
 * means a table another table points at must not drop rows while placing them — only the leaves may.
 *
 * Ids travel unchanged, because a step that names its task has to keep naming it after a restore; every
 * id in the file is checked against the repo's own guard before it reaches SQL, and a row that names an
 * account other than the restoring one is refused outright instead of being trusted with a session's
 * tenant column.
 *
 * A restore replaces this section's tables for one account and nothing else, so a restored account is not
 * the same as one that was never wiped: a habit that was mid-run is stopped, an interval that was open is
 * gone, a task's file is listed only if the hub still holds it, and the published feed and mail address it
 * used to have are waiting to be issued again. The summary says how many rows landed and which did not.
 */

export { TODOS_BACKUP_VERSION } from './todos-backup-rules'
export {
  todosBackupCarriedTables,
  todosBackupExcludedTables,
  todosBackupCarriedColumns,
  todosBackupExcludedColumns,
} from './todos-backup-specs'
export type { TodosBackupSummary } from './todos-backup-specs'
export { readBackupTodos, applyBackupTodos } from './todos-backup-io'
