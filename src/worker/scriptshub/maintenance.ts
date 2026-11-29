const EVENT_RETENTION_DAYS = 365
const DELETE_BATCH = 1000

export async function pruneScriptsHubAnalytics(db: D1Database, now = Date.now()): Promise<number> {
  const cutoff = Math.floor(now / 1000) - EVENT_RETENTION_DAYS * 24 * 60 * 60
  const events = await db.prepare(
    `DELETE FROM scriptshub_events
      WHERE rowid IN (
        SELECT rowid FROM scriptshub_events
         WHERE at < ?
         ORDER BY rowid LIMIT ?
      )`,
  ).bind(cutoff, DELETE_BATCH).run()
  const rates = await db.prepare('DELETE FROM scriptshub_rate_limits WHERE window_start < ?')
    .bind(Math.floor(now / 1000) - 3600).run()
  return Number(events.meta?.changes ?? 0) + Number(rates.meta?.changes ?? 0)
}
