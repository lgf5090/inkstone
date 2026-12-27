/** Import-owned statements that drop note mappings after the note itself is gone or trashed. */
type StillTrashedPredicate = (table: string, column: string) => string

export function importMappingPurgeStatements(
  db: D1Database,
  userId: string,
  noteId: string,
  guardSql: string,
  bindValues: unknown[],
): D1PreparedStatement[] {
  return [
    db.prepare(
      `DELETE FROM import_mappings WHERE user_id = ?1 AND entity = 'note' AND target_id = ?2 AND ${guardSql}`,
    ).bind(userId, noteId, ...bindValues),
  ]
}

export function importMappingTrashPurgeStatements(
  db: D1Database,
  userId: string,
  idsJson: string,
  inTrashSql: string,
  stillTrashed: StillTrashedPredicate,
): D1PreparedStatement[] {
  return [
    db.prepare(
      `DELETE FROM import_mappings WHERE user_id = ?1 AND entity = 'note' AND target_id ${inTrashSql} AND ${stillTrashed('import_mappings', 'target_id')}`,
    ).bind(userId, idsJson),
  ]
}