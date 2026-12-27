/** Blog-owned statements that withdraw projections whose source notes are merged away. */
export function blogNoteWithdrawStatements(
  db: D1Database,
  userId: string,
  idPlaceholders: string,
  guardSql: string,
  bindValues: unknown[],
): D1PreparedStatement[] {
  return [
    db.prepare(
      `UPDATE blog_pages SET published_at = NULL WHERE user_id = ? AND note_id IN (${idPlaceholders}) AND ${guardSql}`,
    ).bind(userId, ...bindValues),
    db.prepare(
      `UPDATE blog_posts SET status = 'withdrawn' WHERE user_id = ? AND note_id IN (${idPlaceholders}) AND ${guardSql}`,
    ).bind(userId, ...bindValues),
  ]
}