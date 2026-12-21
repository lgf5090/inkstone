/** Shape of one append-only schema migration entry. */
export interface SchemaMigration {
  version: number
  statements: readonly string[]
  skipIfColumnExists?: { table: string; column: string }
  /**
   * The mirror of the guard above, for a migration that takes a column away rather than adding one.
   *
   * `skipIfColumnExists` answers "is the shape this version writes already here", which is the only
   * question an `ADD COLUMN` can ask. A `DROP COLUMN` fails outright on a database that never had the
   * column — every fresh one, since the table declaration no longer carries it — so its version is
   * satisfied by the column being absent. The ledger records the number either way, so the next boot
   * asks once instead of every time.
   */
  skipIfColumnMissing?: { table: string; column: string }
}
