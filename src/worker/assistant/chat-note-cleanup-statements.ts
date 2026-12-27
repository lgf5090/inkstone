/** Chat-owned statements that detach note pointers when notes are purged, trashed or merged. */
export type StillTrashedPredicate = (table: string, column: string) => string

export function chatNoteReassignStatements(
  db: D1Database,
  targetId: string,
  userId: string,
  idPlaceholders: string,
  guardSql: string,
  bindValues: unknown[],
): D1PreparedStatement[] {
  const move = (table: string) => db.prepare(
    `UPDATE ${table} SET note_id = ? WHERE user_id = ? AND note_id IN (${idPlaceholders}) AND ${guardSql}`,
  ).bind(targetId, userId, ...bindValues)
  return [move('chat_artifacts'), move('chat_conversations'), move('chat_memories'), move('chat_runs')]
}

export function chatNotePurgeStatements(
  db: D1Database,
  userId: string,
  noteId: string,
  guardSql: string,
  bindValues: unknown[],
): D1PreparedStatement[] {
  const guard = `AND ${guardSql}`
  const detach = (table: string) => db.prepare(
    `UPDATE ${table} SET note_id = NULL WHERE user_id = ?1 AND note_id = ?2 ${guard}`,
  ).bind(userId, noteId, ...bindValues)
  return [
    detach('chat_artifacts'),
    detach('chat_conversations'),
    db.prepare(
      `DELETE FROM chat_note_writes WHERE user_id = ?1 AND note_id = ?2 ${guard}`,
    ).bind(userId, noteId, ...bindValues),
    detach('chat_memories'),
    detach('chat_runs'),
  ]
}

export function chatNoteTrashPurgeStatements(
  db: D1Database,
  userId: string,
  idsJson: string,
  inTrashSql: string,
  stillTrashed: StillTrashedPredicate,
): D1PreparedStatement[] {
  const detach = (table: string) => db.prepare(
    `UPDATE ${table} SET note_id = NULL WHERE user_id = ?1 AND note_id ${inTrashSql} AND ${stillTrashed(table, 'note_id')}`,
  ).bind(userId, idsJson)
  return [
    detach('chat_artifacts'),
    detach('chat_conversations'),
    db.prepare(
      `DELETE FROM chat_note_writes WHERE user_id = ?1 AND note_id ${inTrashSql} AND ${stillTrashed('chat_note_writes', 'note_id')}`,
    ).bind(userId, idsJson),
    detach('chat_memories'),
    detach('chat_runs'),
  ]
}